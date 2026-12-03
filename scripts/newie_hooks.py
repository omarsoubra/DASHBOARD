#!/usr/bin/env python3
"""
newie_hooks.py - connect Newie (client payments) to the LOCKED IN api.

Newie calls our receiver (api ?type=newieHook) every time a payment or
subscription changes. This script registers those REST hooks with Newie, shows
what it registered, and can remove them again.

Needs (environment, never on the command line, never printed):
    NEWIE_API_TOKEN     the token from the Newie app -> Provider settings
    NEWIE_RECEIVER_URL  the full receiver URL, including the secret key:
                        https://<project>.supabase.co/functions/v1/api?type=newieHook&k=<NEWIE_HOOK_KEY>
                        (same NEWIE_HOOK_KEY value as the api function's secret)

Usage:
    python3 scripts/newie_hooks.py test                 # is the token good? (api_testAuth)
    python3 scripts/newie_hooks.py create [--dry-run]   # register hooks for the useful events
    python3 scripts/newie_hooks.py list                 # what this script registered (local record)
    python3 scripts/newie_hooks.py destroy --id <restHookID> | --all

Newie's API is not publicly documented. Known: X-API-TOKEN header, GET
/api_testAuth, POST /restHooks_create -> {success, restHookID, url, event},
DELETE /restHooks_destroy (restHookID in the body). The create body fields are a
best guess, so `create` tries the Zapier-style event names first (paid_payment,
overdue_payment...) with a few body shapes, then the plain names (payment,
subscription, purchase). It prints what worked. Each hook URL carries its event
name (&e=...) so the receiver knows the event even if the payload does not.

The token and the secret key are never printed: URLs are shown with k=*****.
Hook ids are kept in ~/.lockedin/newie_hooks.json (no token, no key) so they can
be removed later.
"""
import argparse
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

BASE = os.environ.get('NEWIE_API_BASE', 'https://us-central1-newie-production.cloudfunctions.net').rstrip('/')
STATE = os.path.expanduser('~/.lockedin/newie_hooks.json')

# The names in the community OpenAPI spec for Newie (jentic-public-apis, newie.co): restHooks_create takes `url` and
# `event` as QUERY parameters, with dotted event names. payout.created is left out (it is the coach's own payout).
DOTTED_EVENTS = [
    'payment.paid', 'payment.overdue', 'payment.uncollectible', 'payment.voided', 'payment.skipped', 'payment.created',
    'subscription.created', 'subscription.started', 'subscription.renewed', 'subscription.paused', 'subscription.ended',
    'purchase.created',
]
ZAPIER_EVENTS = [
    'paid_payment', 'overdue_payment', 'uncollectible_payment', 'voided_payment', 'skipped_payment', 'changed_payment',
    'created_subscription', 'started_subscription', 'renewed_subscription', 'paused_subscription', 'ended_subscription',
    'changed_subscription', 'created_purchase', 'changed_purchase',
]
PLAIN_EVENTS = ['payment', 'subscription', 'purchase']
BODY_SHAPES = [
    lambda url, ev: {'url': url, 'event': ev},
    lambda url, ev: {'target_url': url, 'event': ev},
    lambda url, ev: {'hookUrl': url, 'event': ev},
]


def token():
    t = os.environ.get('NEWIE_API_TOKEN', '').strip()
    if not t:
        sys.exit('NEWIE_API_TOKEN is not set. Copy it from the Newie app (Provider settings) into the environment.')
    return t


def scrub(text):
    """Remove the token and the hook key from anything we print."""
    s = str(text)
    t = os.environ.get('NEWIE_API_TOKEN', '').strip()
    if t:
        s = s.replace(t, '*****')
    s = re.sub(r'([?&]k=)[^&\s"\']+', r'\1*****', s)
    return s


def call(method, path, body=None, query=None):
    data = json.dumps(body).encode() if body is not None else (b'' if method == 'POST' else None)
    if query:
        path += '?' + urllib.parse.urlencode(query)
    req = urllib.request.Request(BASE + path, data=data, method=method,
                                 headers={'X-API-TOKEN': token(), 'Content-Type': 'application/json', 'Accept': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            raw = r.read().decode('utf-8', 'replace')
            code = r.status
    except urllib.error.HTTPError as e:
        raw = e.read().decode('utf-8', 'replace')
        code = e.code
    except urllib.error.URLError as e:
        return 0, {'error': scrub(e.reason)}
    try:
        j = json.loads(raw) if raw else {}
    except ValueError:
        j = {'text': raw[:300]}
    return code, j


def receiver():
    u = os.environ.get('NEWIE_RECEIVER_URL', '').strip()
    if not u:
        sys.exit('NEWIE_RECEIVER_URL is not set (the api URL with ?type=newieHook&k=<NEWIE_HOOK_KEY>).')
    q = urllib.parse.parse_qs(urllib.parse.urlparse(u).query)
    if q.get('type') != ['newieHook'] or len((q.get('k') or [''])[0]) < 16:
        sys.exit('NEWIE_RECEIVER_URL must contain type=newieHook and k=<the secret key, 16+ characters>.')
    return u


def load_state():
    try:
        with open(STATE) as f:
            return json.load(f)
    except (OSError, ValueError):
        return {'hooks': []}


def save_state(st):
    os.makedirs(os.path.dirname(STATE), exist_ok=True)
    with open(STATE, 'w') as f:
        json.dump(st, f, indent=2)
    os.chmod(STATE, 0o600)


def cmd_test(_a):
    code, j = call('GET', '/api_testAuth')
    if code == 200 and j.get('success'):
        u = j.get('user') or {}
        print('Token OK. Newie account: %s (%s)' % (u.get('name') or '?', u.get('email') or '?'))
        print('Tip: add that email to NEWIE_IGNORE_EMAILS on the api function so it is never read as a client email.')
        return 0
    print('Token refused (HTTP %s): %s' % (code, scrub(json.dumps(j))[:300]))
    return 1


def try_create(url, ev, shapes):
    hook_url = url + '&e=' + urllib.parse.quote(ev)
    last = None
    if 'q' in shapes:                       # the spec's way: query parameters, no body
        code, j = call('POST', '/restHooks_create', query={'url': hook_url, 'event': ev})
        if code in (200, 201) and j.get('success') and j.get('restHookID'):
            return 'q', j
        last = (code, j)
    for i in [x for x in shapes if x != 'q']:
        code, j = call('POST', '/restHooks_create', BODY_SHAPES[i](hook_url, ev))
        if code in (200, 201) and j.get('success') and j.get('restHookID'):
            return i, j
        last = (code, j)
    return None, last


def cmd_create(a):
    url = receiver()
    events = DOTTED_EVENTS
    if a.dry_run:
        print('Dry run, nothing sent. Would POST %s/restHooks_create for:' % BASE)
        for ev in events:
            print('  %-24s -> %s' % (ev, scrub(url + '&e=' + ev)))
        print('and, if Newie refuses those names: %s' % ', '.join(PLAIN_EVENTS))
        return 0
    if cmd_test(a) != 0:
        return 1
    st = load_state()
    have = {h['event'] for h in st['hooks']}
    shapes = ['q'] + list(range(len(BODY_SHAPES)))
    made, refused = [], []
    for ev in events:
        if ev in have:
            print('  %-24s already registered (%s)' % (ev, next(h['id'] for h in st['hooks'] if h['event'] == ev)))
            continue
        shape, res = try_create(url, ev, shapes)
        if shape is None:
            refused.append((ev, res))
            print('  %-24s refused (HTTP %s): %s' % (ev, res[0], scrub(json.dumps(res[1]))[:200]))
            continue
        shapes = [shape]   # Newie took this body shape: use only it from now on
        st['hooks'].append({'id': res['restHookID'], 'event': ev, 'url': scrub(res.get('url') or url), 'scope': res.get('scope')})
        made.append(ev)
        print('  %-24s OK  restHookID=%s' % (ev, res['restHookID']))
        save_state(st)
    if not made and len(refused) == len(events) and not have:
        print('Newie refused every dotted name. Trying the older names: %s' % ', '.join(ZAPIER_EVENTS + PLAIN_EVENTS))
        shapes = ['q'] + list(range(len(BODY_SHAPES)))
        for ev in ZAPIER_EVENTS + PLAIN_EVENTS:
            shape, res = try_create(url, ev, shapes)
            if shape is None:
                print('  %-24s refused (HTTP %s): %s' % (ev, res[0], scrub(json.dumps(res[1]))[:200]))
                continue
            shapes = [shape]
            st['hooks'].append({'id': res['restHookID'], 'event': ev, 'url': scrub(res.get('url') or url), 'scope': res.get('scope')})
            made.append(ev)
            print('  %-24s OK  restHookID=%s' % (ev, res['restHookID']))
            save_state(st)
    print('\n%d hook(s) created%s. Record: %s' % (len(made), (' (%s)' % ('query parameters' if shapes[0] == 'q' else 'body %s' % list(BODY_SHAPES[shapes[0]]('u', 'e').keys()))) if made else '', STATE))
    return 0 if made or have else 1


def cmd_list(_a):
    st = load_state()
    if not st['hooks']:
        print('No hooks recorded by this script (%s).' % STATE)
        return 0
    for h in st['hooks']:
        print('  %-24s %s  %s' % (h['event'], h['id'], h.get('url', '')))
    print('(Newie has no documented list call; this is the local record of what this script created.)')
    return 0


def cmd_destroy(a):
    st = load_state()
    ids = [h['id'] for h in st['hooks']] if a.all else ([a.id] if a.id else [])
    if not ids:
        sys.exit('Give --id <restHookID> or --all.')
    left = []
    for h in st['hooks']:
        if h['id'] not in ids:
            left.append(h)
    for hid in ids:
        # the spec wants the hook's own URL too; the key in it is only known inside a create run, so send what we have
        hurl = os.environ.get('NEWIE_RECEIVER_URL', '').strip() or next((h.get('url', '') for h in st['hooks'] if h['id'] == hid), '')
        code, j = call('DELETE', '/restHooks_destroy', query={'restHookID': hid, 'url': hurl})
        if code not in (200, 204):
            code, j = call('DELETE', '/restHooks_destroy', {'restHookID': hid})
        good = code in (200, 204) and (j.get('success', True) is not False)
        print('  %s %s (HTTP %s)%s' % ('removed' if good else 'NOT removed', hid, code, '' if good else ': ' + scrub(json.dumps(j))[:200]))
        if not good:
            left += [h for h in st['hooks'] if h['id'] == hid]
    st['hooks'] = left
    save_state(st)
    return 0


def main():
    p = argparse.ArgumentParser(description='Register / list / remove Newie REST hooks for LOCKED IN payments.')
    sub = p.add_subparsers(dest='cmd', required=True)
    sub.add_parser('test')
    c = sub.add_parser('create')
    c.add_argument('--dry-run', action='store_true')
    sub.add_parser('list')
    d = sub.add_parser('destroy')
    d.add_argument('--id')
    d.add_argument('--all', action='store_true')
    a = p.parse_args()
    return {'test': cmd_test, 'create': cmd_create, 'list': cmd_list, 'destroy': cmd_destroy}[a.cmd](a)


if __name__ == '__main__':
    sys.exit(main())
