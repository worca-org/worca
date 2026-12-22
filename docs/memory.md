# Memory

Memory is what Worca remembers across runs and chats: short markdown notes
with rules and preferences that agents read before they work. There are three
kinds. **Global** memory holds the rules every project shares. **Project**
memory holds one project's own notes. **Team** memory shares a project's notes
with your teammates. A run on this machine writes its notes into memory
itself. A run in a sandbox proposes them, and you decide which ones stay.

## Where to find it

- **Global memory:** **Settings › Memory**. It shows from the **Advanced**
  level (see [ui-levels.md](ui-levels.md)).
- **Project memory:** open a project from the sidebar's **Projects** page and
  click its **Memory** tab.
- **Team memory:** the **Team** view inside a project's **Memory** tab.

## The three scopes

**Global** notes load into every run and chat. **Project** notes load only
for that project. **Team** memory is a project setting, off by default. It
needs a git project with an `origin` remote, and it keeps the shared notes on
a `worca-memory` branch of that repository. A secret check runs before
anything is shared.

In the project's **Memory** tab, **Notes | Team** switches between the two
views. The **Team** view has a **Local · Team · Both** choice for which memory
runs and chats load:

- **Local**: this machine's notes only (team memory is off).
- **Team**: the team's notes only.
- **Both**: the team's notes and yours. Your note wins over the team's note
  of the same name.

Each note carries a state: **Local only**, **Shared**, **Team only**,
**Pending push**, **Held**, **Blocked** or **Removing from the team**. Click
**Sync now** to fetch and push straight away. The notes that existed before
you turned team memory on stay on this machine until you pick which to share
with **Share existing notes…** (or **Review notes…** in the one-time offer).
Click **Compare…** to settle a note the team holds differently from you, and
**Undo last seeding** to put your local notes back as they were before the
seeding. It also releases the notes the seeding held back. Notes it already
shared stay on the team; use **Remove from team** on a note to take it off.

When Worca finds that a project's `origin` already has team memory, the
project's **Overview** says "Your team shares memory for this repository".
Click **Turn on** to use it, or **Not now** to leave it.

## Notes

The **Notes** view lists the files in a scope. Click a file to open it, or
click **New file** to add one. A file is markdown with a short header: its
name, a one-line description of when it matters, and optional `paths` so it
loads only when a matching file is read. Worca stamps the source and the date.
Click **Save** to keep your edit, or **Delete** to remove the file.

The **History** card lists snapshots of the scope. Each one holds every file
the scope had just before a change. Click **Restore** on a snapshot to put the
whole scope back as it was then: files added since are removed, and the others
get the text they had then. Worca takes a snapshot of the current files first,
so you can restore that one to go forward again.
History shows from the **Expert** level. The health card, with its
**Defragment** button, also shows from Expert, except that an overdue or failing store always shows it.

## What runs write

While a run works, its agents can add a note, change one or empty one. After
each step of a run on this machine, those notes go straight into memory,
stamped with the run they came from. No one has to approve them. The run's log
says what changed, in a line such as `Memory: +1 ~0 -0 by implementer: added
testing.md`, and its page lists them in its **Memory** tab (Advanced), one row per
note per step, from the moment the first one is stored; a row opens its note
here (the row of a removed note or of a failed write opens nothing). The
run's later steps still load the notes the run started with. The next run
loads the new ones.

An agent can also change the notes a step loads, for example under an engine
other than Claude Code. After each step, Worca puts them back as the run started
with them, and the log counts each change as a failed write. When steps run side
by side, the change is reported under the step that finished first, and a step
that started before it was put back may have loaded it.

When team memory is on, a project note a run adds or changes is shared with
the team, and a shared note a run empties is removed from the team. No click is
needed. The secret check still runs first and stops a push that holds a secret.

A project whose team memory is set to **Team: team notes only** does not load
its other local notes into runs. A run that writes a note with the name of one
of them replaces it, and the run's log says so in one line. With team memory on,
that note is then shared with the team. The note it replaced is kept in a
**History** snapshot.

**History** keeps the last 20 snapshots of each scope. Each step of a run that
changes a note takes one first, so a note the run replaced or removed is in that
snapshot. **Restore** does not bring back one note: it puts the whole scope
back, so the notes written since that snapshot are removed too.

To get one note back and keep the rest, open its file in the snapshot's folder
on the machine that runs Worca, paste the text into the note and click **Save**.
The folder is `memory/.history/global/<snapshot>/` for Global and
`memory/.history/projects/<projectKey>/<snapshot>/` for a project, under
`~/.worca-cc` by default ([storage.md](storage.md)). Hover a row in **History**
to see the snapshot's name.

A scope that is full (50 files by default) refuses a run's new notes until you
defragment it. Changes and removals of existing notes still go in. The health
card then shows **Defragment overdue** and says the scope is full.

A repeating schedule can run the defragment for you, with no one there. Make one
schedule per scope, for example:

```bash
worca --memory-scope global --workflow wf_memory_defrag --every "day 03:30"
```

See [scheduled-runs.md](scheduled-runs.md) for the schedule forms.

To keep a run from loading or writing any notes, turn on **Run without memory**
in the new-run form's **Advanced** section (Advanced level and up). No notes
load and none are written. It helps when you want to compare a run with and
without memory.

### Notes waiting for approval

A run in a sandbox (Docker or E2B) does not write memory itself. Its notes wait
in a **Waiting for approval** list, at the top of the scope's **Memory** view
below Expert, with the run they came from. Notes that runs of older Worca
versions proposed wait there too. Each proposal says whether it would **Add** a
note, **Update** one or **Remove** one. An update lets you open **The note now**
to see what it replaces.

- Click **Approve** to write the note. When team memory is on, it is shared
  too.
- Click **Reject** to drop it.

## Defragment

Notes pile up. The health card at the top of a scope shows a badge (**No
memory yet**, **Healthy**, **Defragment due**, **Defragment overdue** or
**Writes failing**) with the file count and the writes since the last
defragment. Click **Defragment** to merge duplicate topics, split overgrown
files, drop stale rules and tighten the one-line descriptions.

A defragment is an ordinary run, so it shows in your runs list. The previous
files stay in **History**. While one is live, the button reads **Open run** and
takes you to it. A global defragment needs a registered project to run in: the
card says "Runs on" that project, and you pick another on the New run page. You
can also start it from the New run page with the **Memory defragment** workflow
and its **Memory scope** control: **Global** or **Project**. That control shows at
Expert; below Expert the run uses Global.

The **▾** beside **Defragment** offers **Schedule…**. It opens the New schedule dialog
set to Memory defragment and this scope (and, for global memory, the project it runs
on), weekly on Monday at 09:00 to start with; change the time before you press
**Schedule**. It is offered while a defragment runs too: the schedule starts its
runs later.

The model every defragment run uses is a helper job: change it under **Models ›
Jobs › Helper jobs** for an engine that has that job, or under **Roles** for the others (see [models.md](models.md)).

## Measuring path-scoped loads

A note with `paths:` loads only when an agent touches a matching file. Each such
load is kept, one row per load, in the run's `memory-loads.ndjson` (in its
pipeline folder, see [storage.md](storage.md)). The file is indexed as kind
`memory-loads`. It is not in the run's Artifacts list, but it can still be opened
by its exact path. It is removed with the run (Archive, or `runLimits.keepRunsDays`).

### What a row is

A `load` row is one `path_glob_match` event from Claude Code's
`InstructionsLoaded` hook. It holds:

- the execution: `executionId`, `execFile` (the hook file's name), `nodeId`, `role`;
- the note: `path`, `note` (`project:billing`), `scope`, `projectKey`;
- its size: `bytes` and the first 12 hex of its `sha256`, from the run's frozen set
  (`bytesFrom: frozen-set`), or from `memory.json` on a resume (`ledger`), else
  `bytes: null` and `bytesFrom: unknown`;
- the trigger path relative to the run's folder (`trigger`), or `null` with
  `triggerState` `absent` or `refused`;
- `thread` (`main`, `sub-agent` or `unknown`), `agentType` (the sub-agent type)
  and `agentInstance: unknown`;
- `claim`, `n`, `drain` (`execution`, `run-end` or `resume`), `late` and `drainedAt`.

A `drain` row follows each hook file. It counts the lines read, the rows kept,
`duplicates`, `overCap` (rows the size cap dropped), `refused` (oversize,
malformed, another load reason, an unsafe path), `truncatedBytes` (bytes past
the 2 MiB read cap: not kept as rows, still counted in the usage tally) and
`bytesUnknown`. An execution whose hook was on but loaded nothing gets a `drain`
row with `hookFile: absent`. The file holds at most 8 MiB of load rows plus
256 KiB for drain rows. Rows past the cap are counted only, and the run log
says so once.

### Caveats

- A row says Claude Code loaded the note into a session. It does not say the
  model used it. Copying or scoping a note is not a load. The usage counts are
  one `hit` per note per drain, not per load.
- `bytes` is the size of the note file, frontmatter included. It is not tokens.
- No load time is kept. `drainedAt` is the time of the drain.
- Sub-agents of the same type cannot be told apart.
- Only Claude Code steps produce rows. Codex, Copilot, Cursor, Gemini, Goose,
  OpenCode and Qwen have no such signal: read their absence as unsupported, not
  as zero.
- Steps in a sandbox (E2B or Docker) are unverified: the hook command names paths
  on the host.
- A run with no `paths:` note mounted, and a defragment run, keep nothing.
- Rows that arrive after the run's last drain stay in `memory-loads/*.jsonl` and
  are not in the file.
- A drain that cannot take `memory-loads/.retain.lock` (held, or left by a
  harness that died) still counts the loads, but keeps no rows for them; one
  debug line in the run log says `memory loads not retained: lock busy`. A hook file that could
  not be drained stays in `memory-loads/` for a later drain.
- The file is in the pipeline folder, which agents can write. It is a measurement,
  not a tamper-proof record. The same holds for the bytes a resume reads from
  `memory.json`.

### Collecting five runs after deployment

Use five ordinary runs that people start anyway. Do not start paid runs only to
reach five.

1. Check that the deployed Worca includes this change, and note the deploy time.
2. Find the runs with the file, newest first, with a read-only query. Run it
   while Worca is running: on a stopped server, add `&immutable=1` after
   `mode=ro`.

   ```bash
   sqlite3 "file:$HOME/.worca-cc/worca-cc.db?mode=ro" "select p.id, p.started_at from artifacts a join pipelines p on p.id=a.pipeline_id where a.kind='memory-loads' and p.status='done' and p.archived_at is null order by p.started_at desc limit 5"
   ```

   Keep only runs started after the deploy time. A run's folder is
   `ls -d ~/.worca-cc/store/*/pipelines/*-<id>`.
3. For each run, set `D=<the run's folder>` and `F="$D/memory-loads.ndjson"`,
   then run these read-only commands. Each prints tab-separated lines and skips
   lines it cannot parse.

   Per execution and thread: execution, thread, sub-agent type, load rows,
   distinct notes, known bytes, rows with unknown bytes.

   ```bash
   node -e 'const r=require("fs").readFileSync(process.argv[1],"utf8").split("\n").flatMap(l=>{try{return [JSON.parse(l)]}catch{return []}}).filter(x=>x.type==="load");const g=new Map();for(const x of r){const k=[x.executionId||x.execFile,x.thread,x.agentType||"-"].join("\t");const v=g.get(k)||{n:0,notes:new Set(),b:0,u:0};v.n++;v.notes.add(x.path);if(x.bytes==null)v.u++;else v.b+=x.bytes;g.set(k,v)}for(const [k,v] of g)console.log([k,v.n,v.notes.size,v.b,v.u].join("\t"))' "$F"
   ```

   Per run: load rows, known bytes, and the largest bytes of one execution and
   sub-agent type (compare it with the 34 notes / 152,034 B seen once).

   ```bash
   node -e 'const r=require("fs").readFileSync(process.argv[1],"utf8").split("\n").flatMap(l=>{try{return [JSON.parse(l)]}catch{return []}}).filter(x=>x.type==="load");let b=0;const g=new Map();for(const x of r){if(x.bytes==null)continue;b+=x.bytes;const k=(x.executionId||x.execFile)+" "+(x.agentType||x.thread);g.set(k,(g.get(k)||0)+x.bytes)}const top=[...g].sort((a,c)=>c[1]-a[1])[0]||["-",0];console.log([r.length,b,top[0],top[1]].join("\t"))' "$F"
   ```

   The 10 triggers with the most bytes:

   ```bash
   node -e 'const r=require("fs").readFileSync(process.argv[1],"utf8").split("\n").flatMap(l=>{try{return [JSON.parse(l)]}catch{return []}}).filter(x=>x.type==="load"&&x.bytes!=null);const g=new Map();for(const x of r){const k=x.trigger||"("+x.triggerState+")";g.set(k,(g.get(k)||0)+x.bytes)}for(const [k,v] of [...g].sort((a,c)=>c[1]-a[1]).slice(0,10))console.log(k+"\t"+v)' "$F"
   ```

   Data quality: the drain rows' sums and the late rows. Then list the hook files
   no drain took (`ls "$D/memory-loads"`: anything there is undrained).

   ```bash
   node -e 'const a=require("fs").readFileSync(process.argv[1],"utf8").split("\n").flatMap(l=>{try{return [JSON.parse(l)]}catch{return []}});const d=a.filter(x=>x.type==="drain");const s=k=>d.reduce((n,x)=>n+(Number(x[k])||0),0);const f=k=>d.reduce((n,x)=>n+(Number((x.refused||{})[k])||0),0);console.log(["overCap",s("overCap"),"oversize",f("oversize"),"malformed",f("malformed"),"reason",f("reason"),"unsafePath",f("unsafePath"),"truncatedBytes",s("truncatedBytes"),"bytesUnknown",s("bytesUnknown"),"late",a.filter(x=>x.type==="load"&&x.late===true).length].join("\t"))' "$F"
   ```

   Engine join: each execution in `executions.ndjson` with its role, engine and
   load rows. An execution on another engine reads `unsupported`.

   ```bash
   node -e 'const fs=require("fs"),p=require("path");const rd=f=>fs.readFileSync(f,"utf8").split("\n").flatMap(l=>{try{return [JSON.parse(l)]}catch{return []}});const D=process.argv[1];const ex=new Map();for(const x of rd(p.join(D,"executions.ndjson")))ex.set(x.executionId,{key:x.key,engine:x.engine});const n=new Map();for(const x of rd(p.join(D,"memory-loads.ndjson")))if(x.type==="load")n.set(x.executionId,(n.get(x.executionId)||0)+1);for(const [id,e] of ex)console.log([id,e.key,e.engine,e.engine==="claude"?(n.get(id)||0):"unsupported"].join("\t"))' "$D"
   ```

4. Record for each run: run id, workflow, executions, load rows, known bytes,
   rows with unknown bytes, and the largest bytes of one sub-agent. Then record
   the totals across the five runs.
5. Report the measured bytes that path triggers loaded per execution. Do not turn
   them into a saving: a claim that scoping saves something needs a paired
   comparison, which this measurement does not make.

## Related

- [ui-levels.md](ui-levels.md): which controls show at which level.
- [models.md](models.md): the model a defragment run uses.
- [runs.md](runs.md): what a run is, and how to open it.
- [storage.md](storage.md): where Worca keeps memory on disk.
