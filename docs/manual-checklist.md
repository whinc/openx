# Manual checklist — the change-stream page script

The page script is deliberately outside the automated seams: driving
`visibilitychange`, a dismissed banner and a browser's connection pool needs a
real browser, and a headless harness would cost more than the behaviour it
protects. Everything else about the stream — frames, counters, replay, the four
stream cap, close — is asserted by `tests/e2e.sh`.

Run these ten checks by hand after changing `src/page.ts` or the
`/__events` route. Start with a directory entry whose page is tall enough to
scroll and whose tree has a nested file:

```sh
openx --no-open --idle 600 --port 8087 ~/notes
```

1. **The banner appears and nothing reloads.** Change a listed file
   (`echo >> ~/notes/sub/a.txt`). Within a second a fixed bar appears at the
   top reading `File changed · Reload`; the content stays put, the scroll
   position stays put, and the page does not reload by itself.
2. **Dismiss works.** Press `Dismiss`: the bar goes away and stays away until
   the next change, which brings it back.
3. **Hiding the tab closes the stream.** With DevTools → Network open, switch to
   another tab: the `__events` request disappears. The daemon log shows no new
   request. With `--idle 10` the daemon exits about ten seconds later.
4. **Showing the tab reconnects with the counter.** Switch back: a new
   `__events/<id>?last=<n>` request appears with `n` equal to the last id the
   page saw. Change a file before switching back and the banner is waiting.
5. **A stopped daemon shows `unreachable`.** Run `openx stop`, then change the
   file or wait for the stream to fail: after the 3 s probe the bar reads
   `server stopped · re-run the openx command`, and the page stops retrying.
6. **A restarted daemon shows `expired`.** Start a new daemon on the same port,
   then reload the page or make the stream fail: the probe answers 403 and the
   bar reads `URL expired · re-run the openx command`.
7. **A closed entry shows `gone`.** From another terminal run
   `openx close <id>`: the open page shows `Entry closed` immediately, and a
   reload answers 404 (`no longer served`).
8. **A probe that times out shows the same `unreachable` state.** Freeze the
   daemon (`kill -STOP <pid>`): the probe gets no answer, and after 3 s the bar
   reads `server stopped`. `kill -CONT <pid>` afterwards.
9. **Reload keeps the scroll position.** Scroll halfway down, press `Reload`:
   the page reloads and comes back at the same offset.
10. **A seventh page still opens.** Open six tabs on generated pages: the first
    four hold streams, the fifth and sixth are answered with `poll` and fall
    back to a 5 s request (visible in Network as repeated short
    `__events/<id>?last=` calls). A seventh tab still loads its document,
    because only four connections are ever held.
