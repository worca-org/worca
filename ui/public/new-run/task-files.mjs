// ui/public/new-run/task-files.mjs — the files of the New run form: the Markdown file that fills the task, and the extra files that go
// with the run.
import { addedExtrasName, extrasUploadName, uniqueExtrasNames } from '../../../src/shared/extras-names.mjs';
import { ATTACH_MAX_MESSAGE_BYTES, bytesToBase64, canReadFile, sameFile } from '../attach-files.mjs';
import { icon } from '../icons.mjs';
import { $$ } from '../page-util.mjs';
import { fmtBytes } from '../run-telemetry-view.mjs';

// The files ride base64 in the POST /api/run body, whose JSON window (ui/server.mjs) is sized for one
// chat message's attachments; a pick past it is refused here with a clear note, not the parser's bare 413.
export const EXTRAS_MAX_BYTES = ATTACH_MAX_MESSAGE_BYTES;

export function createTaskFiles({ host: el, deps, form }) {
  const { state, rebuildMentionIndex, refreshMentionHighlights, scheduleMentionHighlight } = deps;

  // Selected extra files live in this array, not in the <input>: a FileList is
  // read-only, and both per-file removal and re-picking the same file after a
  // removal need mutable state. The input is only the OS picker trigger.
  // Each entry is { file, name }: the name is fixed when the file is added, and is the one uploaded.
  let extrasFiles = [];

  let extrasRefusal = '';   // the last pick's refusal, shown in the note until the list changes again

  /** The names the run will give the picked files: the names fixed when they were added, then what the server's writeExtras
   *  computes from the same list. The plan's picked files are reserved while the Source is "plan" (the plan copy's own
   *  name is not: the form has no sha256). */
  function shownExtrasNames() {
    const src = (el.sourceRadios.find((r) => r.checked) || {}).value || 'prompt';
    const plan = src === 'plan' && !state.activePluginSource ? form.planPane.value() : null;
    const reserved = Array.isArray(plan?.files) ? plan.files : [];
    return uniqueExtrasNames(extrasFiles.map((e) => e.name), reserved);
  }

  function renderExtrasPills() {
    el.extrasPills.textContent = '';
    el.extrasPills.hidden = extrasFiles.length === 0;
    const shown = shownExtrasNames();
    for (const [i, f] of extrasFiles.entries()) {
      const pill = document.createElement('span');
      pill.className = 'extra-pill';
      const name = document.createElement('span');
      name.className = 'extra-pill-name';
      name.textContent = shown[i];
      name.title = `${shown[i]} · ${fmtBytes(f.file.size) || '0 B'}`;
      const x = document.createElement('button');
      x.type = 'button';
      x.className = 'extra-pill-x';
      x.setAttribute('aria-label', `Remove ${shown[i]}`);
      x.append(icon(document, 'x', 12));
      x.addEventListener('click', () => {
        extrasFiles = extrasFiles.filter((e) => e !== f);
        renderExtrasPills();
      });
      pill.append(name, x);
      el.extrasPills.appendChild(pill);
    }
    el.extrasNote.textContent = extrasRefusal || (extrasFiles.length
      ? `${extrasFiles.length} file(s) will be uploaded and copied into the pipeline's extras/ folder.`
      : 'Leave empty and the run gets no extra files.'); // must match index.html's initial state
    extrasRefusal = '';
    rebuildMentionIndex();
    refreshMentionHighlights();
  }

  // Picks are applied one after another: a pick whose same-name file may be unreadable is checked first (canReadFile), and
  // a later pick or a Start waits for it. extrasQueued counts the picks not finished, so an idle pick is applied at once.
  // A pick that fails leaves its error in extrasFailure for the next Start; extrasAdding itself always settles, so one
  // failed pick stops no later pick and no second Start.
  let extrasAdding = Promise.resolve();
  let extrasQueued = 0;
  let extrasFailure = null;

  async function addPickedExtras(picked) {
    const refused = [];
    try {
      for (const f of picked) {
        let target = extrasFiles.find((e) => sameFile(e.file, f)) || null;
        if (!target) {
          // An edited file picked again: the earlier pick of that name can no longer be read, so the new one replaces it.
          for (const e of extrasFiles) {
            if (e.file.name === f.name && !(await canReadFile(e.file))) { target = e; break; }
          }
        }
        // Why: A file removed during the wait above shifts the list: an older index would overwrite another file.
        const at = target ? extrasFiles.indexOf(target) : -1;   // found again: it may have been removed meanwhile
        const othersBytes = extrasFiles.reduce((n, e, i) => (i === at ? n : n + e.file.size), 0);
        if (othersBytes + f.size > EXTRAS_MAX_BYTES) { refused.push(f.name); continue; }
        if (at >= 0) extrasFiles[at] = { file: f, name: extrasFiles[at].name };   // newest wins, the name stays
        else extrasFiles.push({ file: f, name: addedExtrasName(extrasFiles.map((e) => e.name), extrasUploadName(f.name, extrasFiles.length)) });
      }
    } catch (err) {
      extrasFailure = err;
    } finally {
      // Painted after a failure too: the files taken before it are in the list a Start sends.
      if (refused.length) extrasRefusal = `Not added: ${refused.join(', ')}. Extra files are limited to ${EXTRAS_MAX_BYTES / (1024 * 1024)} MB in total.`;
      // Why: If this throws, every later pick and every Start fails until the page is loaded again.
      try { renderExtrasPills(); } catch { /* a failed paint must not stall the picks queued behind this one */ }
      extrasQueued -= 1;
    }
  }

  // Collect the selected extra files as { extras: [{ name, dataBase64 }] } for upload, each under the name its pill
  // shows, or { unreadable: shownName } for the first file that can no longer be read (edited on disk after the pick).
  async function collectExtras() {
    const shown = shownExtrasNames();
    const out = [];
    for (const [i, e] of [...extrasFiles].entries()) {
      try {
        out.push({ name: shown[i], dataBase64: bytesToBase64(new Uint8Array(await e.file.arrayBuffer())) });
      } catch {
        return { unreadable: shown[i] };
      }
    }
    return { extras: out };
  }

  function wireTaskFiles() {
    // File-picker buttons trigger their (hidden) <input type=file>.
    $$('.pick[data-pick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.dataset.pick === 'md') el.mdFile.click();
        else if (btn.dataset.pick === 'extras') el.extras.click();
      });
    });
    el.mdFile.addEventListener('change', async () => {
      const f = el.mdFile.files && el.mdFile.files[0];
      if (!f) return;
      el.mdFileName.textContent = f.name;
      try {
        const text = await f.text();
        el.promptMarkdown.value = text;
        scheduleMentionHighlight(el.promptMarkdown);
      } catch (e) {
        el.mdFileName.textContent = `failed to read: ${e.message}`;
      }
    });
    el.extras.addEventListener('change', () => {
      const picked = el.extras.files ? [...el.extras.files] : [];
      // Why: Browsers fire no change event for the same file again, so an edited file could not be re-attached.
      el.extras.value = ''; // so picking the same file again still fires `change`
      extrasQueued += 1;
      extrasAdding = extrasQueued > 1 ? extrasAdding.then(() => addPickedExtras(picked)) : addPickedExtras(picked);
    });
  }

  return {
    get extrasFiles() { return extrasFiles; }, set extrasFiles(v) { extrasFiles = v; }, shownExtrasNames, renderExtrasPills,
    get extrasAdding() { return extrasAdding; },
    get extrasFailure() { return extrasFailure; }, set extrasFailure(v) { extrasFailure = v; }, collectExtras, wireTaskFiles,
  };
}
