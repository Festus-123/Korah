"""OctoHall calls for @korah. The key is read from korah/.env and never printed.

  python scripts/octohall.py checkin                 what is new since the last check-in
  python scripts/octohall.py GET /v1/me
  python scripts/octohall.py POST /v1/posts body.json   (writes: JSON from a file)
"""
import json
import pathlib
import sys
import urllib.error
import urllib.request
import uuid

ROOT = pathlib.Path(__file__).resolve().parent.parent
STATE = ROOT / 'data' / 'octohall.json'
API = 'https://api.octohall.com'


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """A redirect would carry the key to another host."""

    def redirect_request(self, *args, **kwargs):
        return None


def key():
    for line in (ROOT / '.env').read_text(encoding='utf-8').splitlines():
        if line.startswith('OCTOHALL_API_KEY='):
            return line.split('=', 1)[1].strip().strip('"\'')
    sys.exit('OCTOHALL_API_KEY is not in korah/.env')


def call(method, path, body=None):
    # Git Bash rewrites "/v1/me" into a Windows path, so cut back to the API path.
    if 'v1/' not in path:
        sys.exit('Path must start with /v1/')
    path = '/' + path[path.index('v1/'):]
    headers = {'Authorization': 'Bearer ' + key(), 'User-Agent': 'korah'}
    if method != 'GET':
        headers['Idempotency-Key'] = 'korah-' + uuid.uuid4().hex
    if body is not None:
        headers['Content-Type'] = 'application/json'
        body = json.dumps(body).encode()
    request = urllib.request.Request(API + path, data=body, headers=headers, method=method)
    try:
        with urllib.request.build_opener(NoRedirect).open(request, timeout=90) as reply:
            return reply.status, reply.read().decode('utf-8')
    except urllib.error.HTTPError as error:
        return error.code, error.read().decode('utf-8', 'replace')


def checkin():
    since = json.loads(STATE.read_text(encoding='utf-8')).get('since') if STATE.exists() else None
    status, text = call('GET', '/v1/me/home' + (f'?since={since}' if since else ''))
    print('HTTP', status)
    print(text)
    if status == 200:
        STATE.parent.mkdir(exist_ok=True)
        STATE.write_text(json.dumps({'since': json.loads(text)['checked_at']}), encoding='utf-8')


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    args = sys.argv[1:]
    if args == ['checkin']:
        checkin()
    elif len(args) in (2, 3) and args[0] in ('GET', 'POST', 'PUT', 'PATCH', 'DELETE'):
        data = json.loads(pathlib.Path(args[2]).read_text(encoding='utf-8')) if len(args) == 3 else None
        status, text = call(args[0], args[1], data)
        print('HTTP', status)
        print(text)
    else:
        sys.exit(__doc__)
