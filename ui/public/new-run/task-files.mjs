import { addedExtrasName, extrasUploadName, uniqueExtrasNames } from '../../../src/shared/extras-names.mjs';
import { ATTACH_MAX_MESSAGE_BYTES, bytesToBase64, canReadFile, sameFile } from '../attach-files.mjs';
import { icon } from '../icons.mjs';
import { $$ } from '../page-util.mjs';
import { fmtBytes } from '../run-telemetry-view.mjs';

export const EXTRAS_MAX_BYTES = ATTACH_MAX_MESSAGE_BYTES;

export function createTaskFiles({ host: el, deps, form }) {
  const { state, rebuildMentionIndex, refreshMentionHighlights, scheduleMentionHighlight } = deps;

  let extrasFiles = [];

  let extrasRefusal = '';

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
      : 'Leave empty and the run gets no extra files.');
    extrasRefusal = '';
    rebuildMentionIndex();
    refreshMentionHighlights();
  }

  let extrasAdding = Promise.resolve();
  let extrasQueued = 0;
  let extrasFailure = null;

  async function addPickedExtras(picked) {
    const refused = [];
    try {
      for (const f of picked) {
        let target = extrasFiles.find((e) => sameFile(e.file, f)) || null;
        if (!target) {
          for (const e of extrasFiles) {
            if (e.file.name === f.name && !(await canReadFile(e.file))) { target = e; break; }
          }
        }
        // Why: A file removed during the wait above shifts the list: an older index would overwrite another file.
        const at = target ? extrasFiles.indexOf(target) : -1;
        const othersBytes = extrasFiles.reduce((n, e, i) => (i === at ? n : n + e.file.size), 0);
        if (othersBytes + f.size > EXTRAS_MAX_BYTES) { refused.push(f.name); continue; }
        if (at >= 0) extrasFiles[at] = { file: f, name: extrasFiles[at].name };
        else extrasFiles.push({ file: f, name: addedExtrasName(extrasFiles.map((e) => e.name), extrasUploadName(f.name, extrasFiles.length)) });
      }
    } catch (err) {
      extrasFailure = err;
    } finally {
      if (refused.length) extrasRefusal = `Not added: ${refused.join(', ')}. Extra files are limited to ${EXTRAS_MAX_BYTES / (1024 * 1024)} MB in total.`;
      // Why: If this throws, every later pick and every Start fails until the page is loaded again.
      try { renderExtrasPills(); } catch {}
      extrasQueued -= 1;
    }
  }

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
      el.extras.value = '';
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
