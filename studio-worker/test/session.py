import urllib.parse
"""Shared by the local e2e tests: sign in through the real email-code routes (fake mail, see harness.ts). Test only."""
import json, urllib.request, urllib.error

def sign_in(base, email, access_jwt):
    """Returns the Cookie header value of a CAD SI session for `email`, behind a (fake) Access JWT."""
    def post(path, body):
        r = urllib.request.Request(base + path, data=json.dumps(body).encode(), method='POST',
                                   headers={'content-type': 'application/json', 'origin': base, 'Cf-Access-Jwt-Assertion': access_jwt})
        try:
            with urllib.request.urlopen(r, timeout=30) as a: return a.status, a.read(), a.headers
        except urllib.error.HTTPError as e: return e.code, e.read(), e.headers
    s, _, _ = post('/v1/auth/email/request', {'email': email})
    assert s == 200, ('request', s)
    mail = json.load(urllib.request.urlopen(base + '/__test/mail?to=' + urllib.parse.quote(email)))
    assert mail['code'], 'no code captured'
    s, b, h = post('/v1/auth/email/verify', {'email': email, 'code': mail['code']})
    assert s == 200, ('verify', s)
    cookie = h.get('Set-Cookie', '').split(';')[0]
    assert cookie.startswith('__Host-cadsi_session=cadsi_ws_'), 'no session cookie'
    return cookie
