/**
 * Does OctoHall (and Nebula) accept calls from Google's servers?
 * Paste into a new project at script.google.com, choose testOctoHall, press Run,
 * then copy the execution log. It sends no key and creates nothing.
 */
function testOctoHall() {
  probe_('OctoHall read (expect 200)', 'https://api.octohall.com/v1/rooms');
  probe_('OctoHall write (expect 401 key_missing)', 'https://api.octohall.com/v1/posts', {
    method: 'post',
    contentType: 'application/json',
    payload: '{}',
  });
  probe_('Nebula health (expect 200)', 'https://nova-dux6.onrender.com/health');
}

function probe_(label, url, options) {
  var started = new Date().getTime();
  try {
    var reply = UrlFetchApp.fetch(url, Object.assign({ muteHttpExceptions: true }, options || {}));
    var headers = reply.getHeaders();
    var blocked = headers['x-vercel-mitigated'] || headers['X-Vercel-Mitigated'];
    Logger.log(
      '%s -> HTTP %s in %ss%s | %s',
      label,
      reply.getResponseCode(),
      (new Date().getTime() - started) / 1000,
      blocked ? ' | BLOCKED BY HOST: ' + blocked : '',
      reply.getContentText().slice(0, 160)
    );
  } catch (error) {
    Logger.log('%s -> failed: %s', label, error);
  }
}
