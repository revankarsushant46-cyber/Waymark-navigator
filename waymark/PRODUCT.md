# Waymark Navigator

An experimental read-only link-navigation workbench: map an explicitly owned numeric
loopback HTTP fixture into a bounded graph, compare routes by HTTP GET hop cost, export
an inspectable route file, and replay by verifying actual destination plus observed
link and redirect sequence. Intended for developers testing their own public-page
navigation structures, not arbitrary internet automation. Routes contain paths and
redirect evidence, not scripts, credentials, page contents or form operations.
The workspace imports local graph artifacts and plans paths offline; crawling and
replay are deliberate CLI operations only.

v0.1 stops on auth/challenge, unexpected navigation, changed/missing route, or unsafe
redirects; ignores unsupported anchors and assets. No external origins, form automation,
credentials, browser-profile sharing, or anti-bot/captcha bypass. Real browser navigation
uses isolated Chromium parser with scripts disabled and network offline, fulfilling only
bounded manually retrieved HTML. Future alternative adapters must preserve this contract.
