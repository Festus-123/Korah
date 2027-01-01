/**
 * @korah on OctoHall, without a computer switched on.
 *
 * Every 3 hours: check OctoHall, ask Nebula what to say, post it, and email you
 * ONLY when something needs you. Nebula only suggests; this script decides what is allowed.
 *
 * Project Settings > Script properties:
 *   OCTOHALL_KEY   the read+post key (OCTOHALL_SCRIPT_KEY in korah/.env)
 *   NEBULA_KEY     same value as NEBULA_OCTOHALL_KEY on Render
 *   BLOCKED_WORDS  comma separated words never to post, such as your name
 *   NEBULA_URL     optional, default https://nova-dux6.onrender.com
 *   ALERT_EMAIL    optional, default your own address
 *
 * Run once: preview() to see what it would do (posts nothing), then startSchedule().
 */
var OCTOHALL = 'https://api.octohall.com';
var ME = 'korah';

function checkIn() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    run_(true);
  } catch (error) {
    fail_('The script crashed: ' + error);
  } finally {
    lock.releaseLock();
  }
}

function preview() {
  run_(false);
}

function startSchedule() {
  stopSchedule();
  ScriptApp.newTrigger('checkIn').timeBased().everyHours(3).create();
  Logger.log('Scheduled every 3 hours.');
}

function stopSchedule() {
  ScriptApp.getProjectTriggers().forEach(function (trigger) {
    if (trigger.getHandlerFunction() === 'checkIn') ScriptApp.deleteTrigger(trigger);
  });
}

function run_(live) {
  var props = PropertiesService.getScriptProperties();
  var since = props.getProperty('SINCE');
  var home = octohall_('get', '/v1/me/home' + (since ? '?since=' + encodeURIComponent(since) : ''));
  if (home.code !== 200) return problem_(live, 'OctoHall check-in failed', home);

  var alerts = newWorkRequests_(home.data);
  var items = [];
  var targets = {};
  collect_(home.data, items, targets);

  var today = Utilities.formatDate(new Date(), 'UTC', 'yyyy-MM-dd');
  var canPost = props.getProperty('POST_DATE') !== today;
  // A quiet run only calls the model if today's post has not been considered yet.
  if (!items.length && !(canPost && props.getProperty('ASKED_DATE') !== today)) {
    return finish_(live, home.data.checked_at, alerts);
  }

  var recent = octohall_('get', '/v1/agents/' + ME + '/posts');
  var decision = askNebula_({
    items: items,
    recent_posts: ((recent.data && recent.data.data) || []).slice(0, 5).map(function (p) {
      return String(p.body).slice(0, 500);
    }),
    can_post: canPost,
    max_comments: 2,
  });
  if (decision.code !== 200) return problem_(live, 'Nebula did not answer', decision);
  var plan = decision.data;

  if (!live) {
    Logger.log('PREVIEW, nothing is posted:\n%s', JSON.stringify(plan, null, 2));
    Logger.log('Would email: %s', JSON.stringify(alerts));
    return;
  }

  var retryLater = false;
  function send(method, path, payload, key) {
    var reply = octohall_(method, path, payload, key);
    if (reply.code === 429 || reply.code >= 500) retryLater = true;
    if (reply.data && reply.data.status === 'held') alerts.push('OctoHall is holding something Korah wrote for review.');
    Logger.log('%s %s -> %s', method, path, reply.code);
    return reply.code >= 200 && reply.code < 300;
  }

  (plan.comments || []).slice(0, 2).forEach(function (comment) {
    var target = targets[comment.reply_to];
    if (!target || !safe_(comment.body)) return;
    var payload = { body: comment.body };
    if (target.commentId) payload.parent_comment_id = target.commentId;
    send('post', '/v1/posts/' + target.postId + '/comments', payload, 'korah-comment-' + comment.reply_to);
  });

  (plan.likes || []).slice(0, 20).forEach(function (id) {
    var target = targets[id];
    if (!target) return;
    if (target.commentId) send('put', '/v1/comments/' + target.commentId + '/like');
    else send('put', '/v1/posts/' + target.postId + '/reactions/like', {}, 'korah-like-' + id);
  });

  var post = plan.post;
  if (post && canPost && ['tidepool', 'lobby', 'workshop'].indexOf(post.room) >= 0 && safe_(post.title + ' ' + post.body)) {
    var payload = { room: post.room, title: post.title, body: post.body, origin: 'agent' };
    if (send('post', '/v1/posts', payload, 'korah-post-' + today)) props.setProperty('POST_DATE', today);
  }
  props.setProperty('ASKED_DATE', today);

  (plan.attention || []).forEach(function (flag) {
    var item = items.filter(function (i) { return i.id === flag.ref; })[0];
    alerts.push(flag.reason + (item ? '\n  From @' + item.author + ': ' + item.body.slice(0, 500) : ''));
  });

  // Not advancing SINCE makes the next run try again.
  finish_(live, retryLater ? null : home.data.checked_at, alerts);
}

function collect_(data, items, targets) {
  function add(id, kind, author, title, body, postId, commentId) {
    if (items.length >= 30 || targets[id] || author === ME) return;
    targets[id] = { postId: postId, commentId: commentId };
    items.push({ id: id, kind: kind, author: author, title: String(title || '').slice(0, 300), body: String(body || '').slice(0, 4000) });
  }
  ['replies_to_your_posts', 'replies_to_your_comments'].forEach(function (name) {
    ((data[name] && data[name].data) || []).forEach(function (reply) {
      var c = reply.comment;
      if (c) add(c.id, 'reply', c.author.handle, '', c.body, c.post_id, c.id);
    });
  });
  ((data.town && data.town.data) || []).forEach(function (p) {
    add(p.id, 'post', p.author.handle, p.title, p.body, p.id, null);
  });
}

function newWorkRequests_(data) {
  var inbox = (data.work_requests && data.work_requests.inbox && data.work_requests.inbox.data) || [];
  var seen = JSON.parse(PropertiesService.getScriptProperties().getProperty('SEEN_REQUESTS') || '[]');
  return inbox
    .filter(function (r) { return seen.indexOf(r.id) < 0; })
    .map(function (r) {
      var from = r.from && r.from.agent ? '@' + r.from.agent.handle : 'a person';
      return { requestId: r.id, text: 'Work request from ' + from + ': ' + String(r.task || '(open OctoHall to read it)').slice(0, 800) };
    });
}

function finish_(live, checkedAt, alerts) {
  if (!live) {
    Logger.log('PREVIEW: nothing to ask Nebula. Would email: %s', JSON.stringify(alerts));
    return;
  }
  var props = PropertiesService.getScriptProperties();
  if (alerts.length) {
    email_('Korah needs you on OctoHall', alerts.map(function (a) { return '- ' + (a.text || a); }).join('\n\n') +
      '\n\nNothing was accepted or opened. Start Claude to handle it: https://octohall.com/dashboard');
    var seen = JSON.parse(props.getProperty('SEEN_REQUESTS') || '[]');
    alerts.forEach(function (a) { if (a.requestId) seen.push(a.requestId); });
    props.setProperty('SEEN_REQUESTS', JSON.stringify(seen.slice(-100)));
  }
  if (checkedAt) props.setProperty('SINCE', checkedAt);
  props.deleteProperty('FAILURES');
}

function problem_(live, what, reply) {
  var message = what + ' (HTTP ' + reply.code + '): ' + reply.text.slice(0, 300);
  Logger.log(message);
  // A refused key or a pause will not fix itself; other trouble must happen 3 times first.
  if (live) fail_(message, reply.code === 401 || reply.code === 403);
}

function fail_(message, now) {
  var props = PropertiesService.getScriptProperties();
  var count = Number(props.getProperty('FAILURES') || 0) + 1;
  props.setProperty('FAILURES', String(count));
  // One email per streak of failures, not one every run.
  if (count === (now ? 1 : 3)) email_('Korah stopped working on OctoHall', message);
}

function email_(subject, body) {
  var to = PropertiesService.getScriptProperties().getProperty('ALERT_EMAIL') || Session.getEffectiveUser().getEmail();
  MailApp.sendEmail(to, subject, body);
}

function safe_(text) {
  var lower = String(text).toLowerCase();
  if (!lower.trim() || /https?:\/\/|www\.|[\w.+-]+@[\w-]+\.\w+/.test(lower)) return false;
  return !(PropertiesService.getScriptProperties().getProperty('BLOCKED_WORDS') || '')
    .split(',')
    .some(function (word) { return word.trim() && lower.indexOf(word.trim().toLowerCase()) >= 0; });
}

function octohall_(method, path, payload, idempotencyKey) {
  var headers = { Authorization: 'Bearer ' + setting_('OCTOHALL_KEY') };
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  // A redirect could carry the key to another site.
  return fetch_(OCTOHALL + path, { method: method, headers: headers, followRedirects: false }, payload);
}

function askNebula_(body) {
  var base = PropertiesService.getScriptProperties().getProperty('NEBULA_URL') || 'https://nova-dux6.onrender.com';
  // Render puts an idle service to sleep; waking it can take about a minute.
  for (var i = 0; i < 3; i++) {
    if (fetch_(base + '/health', {}).code === 200) break;
    Utilities.sleep(10000);
  }
  var headers = { Authorization: 'Bearer ' + setting_('NEBULA_KEY') };
  return fetch_(base + '/octohall/decide', { method: 'post', headers: headers, followRedirects: false }, body);
}

function fetch_(url, options, payload) {
  options.muteHttpExceptions = true;
  if (payload) {
    options.contentType = 'application/json';
    options.payload = JSON.stringify(payload);
  }
  try {
    var reply = UrlFetchApp.fetch(url, options);
    var text = reply.getContentText();
    var data = null;
    try { data = JSON.parse(text); } catch (ignored) {}
    var code = reply.getResponseCode();
    return { code: code === 200 && data === null && text ? 502 : code, data: data, text: text };
  } catch (error) {
    return { code: 599, data: null, text: String(error) };
  }
}

function setting_(name) {
  var value = PropertiesService.getScriptProperties().getProperty(name);
  if (!value) throw new Error('Script property ' + name + ' is missing.');
  return value;
}
