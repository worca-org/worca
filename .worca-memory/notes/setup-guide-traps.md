---
name: setup-guide-traps
description: Planning, changing or proving the setup guide (ui/public/setup-assistant, /api/setup/*): nav locks, named models, painters, answers, rigs, CDP proofs
paths: ui/public/setup-assistant/**, ui/public/setup-assistant.mjs, src/core/setup/**, ui/routes/setup-assistant/**, tools/verify-setup-guide-cdp.mjs, tools/button-audit.mjs, test/ui-setup-*.test.mjs
updated: 2026-12-27T23:39:11.012Z
author: Denislav Prinov
---

## Whole-guide rules (a fix that guards only the named site misses painter actions)
- **Painters change step only through the ctx** (`ctx.goTo`, `ctx.flows.back`), which check `navLocked()`. The body is not repainted while `startApply`'s POST is out, so body buttons stay live: a new busy flag joins `navLocked()`. Pin with a held POST and `dispatchEvent(new Event('click'))` on the old body button.
- **A model a role or Chat names is never dropped** (else Apply 400s "unknown model"). Every writer of `access.openai*` / `access.copilot` keeps `namedImports(answers, name, openaiModels)` and the source switch: checklist Clear, `syncImports` at the 200 cap (it re-adds role ids for Copilot only), provider Close, `resetStep('models')`. "In use on Roles" is `r.fixed`. The in-use guard must not read a transient value: OpenAI-compatible picks are stored by plain id, roles name the `catalogId` known only from Find models rows, which a failed or re-addressed Find empties: keep a session-long id->catalogId map and probe after a failed Find.
- **`SETTINGS_CHANGED` (409) is an in-request compare** (`commitSetupPlan`, `src/core/setup/apply.mjs`), not a client revision: the same stale body POSTed again starts a job. A reload after that 409 keeps the guide busy until its late `goTo`.
- **One Models tab rule:** painter and shell title pass the same `modelsTab(answers, tab, ctx.tabOpts())`. Gates whose card is drawn on Claude Code's tab only (Copilot sign-in, GHE.com host, host move, OpenAI address) go in `claudeCardBlocks`; a gate reason names a control drawn for the tabs present.

## Writing a `paint<Step>(ctx)`
- Text inputs call `ctx.edit(mutate, { untest: true, repaint: false })` (a repaint loses caret and selection). Full repaint only for picks that change the markup.
- Repeated buttons need `b.dataset.value = <id>` (`focusKey` is tag + `sg-` classes + `dataset.value || dataset.step`) or a click focuses the first one. Pin with a NON-first item.
- A borrowed class may have no rule in the dialog (`np-results` is scoped to the proxy card): grep it, else add `.setup-card .sg-…`. Every `setup-wizard.css` line holding `.sg-` and not starting `/*` must start `.setup-card`/`.setup-modal`: name classes only on a comment's first line.
- `--field-line` is transparent in the light theme: a mockup's `#E3E3E0` control line is `--line-2`, `#ECECEA` is `--line`.

## Answers and old-dialog facts (`setup-assistant.mjs`)
- Old step ids: `'models'` is the ROLE picks, `'access'` the providers (a rename moves the old test's 12 `goTo('models')`). `access.claude` backs the "Claude Code sign-in" switch and is never sent to the server.
- `skip` puts a whole answer group back: splitting a group over steps needs per-step key lists for Skip step, Use saved values and the Review Team mark. The Skip baseline has no detect answer (`initialAnswers({ saved, entry: 'rerun' })`), so machine-derived defaults differ on an untouched dialog; "differs" is the step's `diffRows` row.
- `answers.models.modelRoles` always holds Claude Code and Codex roles (defaults fill after the team): "a harness with a saved role" reads `savedRoles(saved)`, and a "fill the blanks" team redo never restores a team role.
- **Since "Who does what" (2026-12-28) `GET /api/settings` has no `modelRoles`, `roleDefaults` or `stepModels`:** saved picks and Worca's defaults are
  `settings.whoDoesWhat.facts.programs[h].{picks,worca}`. The server stores a pick equal to Worca's default as `null`, so a filled default never comes
  back as saved: compare with `found.filledIn` too (`rolesBefore`, answers.mjs), or every untouched re-run reads "changed" and offers Apply.
  A test fixture with no `facts` hides it.
- `access.importModels` is REPLACED by the Roles step (`syncImports`) and emptied by a skip: a second writer needs its own list plus one sync. The server takes 1 to 200 ids per list.
- `finishSetup` marks Setup finished at the job's end (`showReady`); a close while it is out reports `finishing`. Don't delay it with a new stop.
- `ENGINE_SETUP` has no `cursor`: read through `engineSetup(name)?.…`. `guardModal` takes `close`, not `onClose`. `copyButton` only builds the button (`copyFromButton` copies). `collectImagesRow` is bound to its own row markup.
- `renderResults` writes "{host}: OK ({ms} ms)" / "{host}: FAIL, {error}". A catalog row's `engine` is only the first of its `harnesses` (use `runsOn`); its source is `bridged`. `test/ui-secret-vault.test.mjs` calls `vaultChoiceSection` twice.

## Rig and app boots
- `h.goTo(id)` is the HANDLE's (`focusStep`: 'models' switches Copilot on and sets `cpAsked`); `h.nav(id)` is plain navigation. `h.click` skips disabled buttons: dispatch `Event('click')` to prove a handler refuses on its own.
- The rig's `flush()` runs every queued timer whatever its delay: pin a delay with `h.queue.map((t) => t.ms)`. A guard on a value not drawn yet needs `h.state()`.
- Ports gated on a later step assert `h.step()`, foot labels, the status line and the apply body (`h.applies()` or `buildApplyBody(h.state().saved, h.state().answers)`); never type into a later step's field.
- Rows opening the model menu: it is appended to `<body>` (`.mdl-pick-pop`), names are `modelName` (strips " (Copilot)"), `.ask-pop-subgroup` shows with 2+ sources, non-first family models sit behind `.ask-more-models` (`allRows` in `test/ui-setup-guide-roles.test.mjs`). `loadModels()` repaints only on Models: a painter elsewhere awaits it and repaints.
- An app boot that walks the guide lists Claude's built-ins in `/api/config` `models` (`custom: false`), or the Models gate stays shut and walks stop with no error.

## Proofs (scratch home, host-settings leak: [[cdp-proofs-read-real-home]])
- `_testing.setSetupProbes` replaces the WHOLE probe object (`ui/routes/setup-assistant/setup.mjs:19`): a missing key turns its row into "Couldn't check this.", so set every key of `defaultProbes()`. The guide opens by itself (`fresh`, on `#new` or `#chat`) only with no project, no run and `welcomeSeen` unset.
- `auditButtons` on a new dialog fails every non-`.btn` button until its hook is in `BUTTON_SPEC.controls` and `STRAY_SPEC.allow`, and every `.btn` label over three words ("Sign in with GitHub", an install command on a `copyButton`) until it matches the decided regex at `tools/button-audit.mjs:84`.
- An apply of settings alone has no job step, so Applying flashes to Ready: hold a role test with `_testing.setSetupDeps({ testModel })`. Finish saves `welcomeSeen` (first-start dialog opens once per home): check a second width by resizing in place.
- Quick Chrome look without a server: render with `test/helpers/setup-guide-rig.mjs`, copy each input's `.value` to its attribute, write `#setup-modal` outerHTML beside `readStyleCss()`, shoot with `"Google Chrome" --headless=new --virtual-time-budget=3000 --window-size=1000,1400 --screenshot=… file://…`.
