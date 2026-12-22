<!--
  A table's RECIPE for one desktop tool (contract/tools.ts) — configured here, in
  the browser, by an admin; run only by the desktop app. Mounted once per tool
  (`tool`): File drop, whose recipe is an ordered list of steps, and the Resolve
  timeline tool, whose recipe is its ONE step — so for it there is nothing to
  order, add, remove, filter or defer, and only the mapping is shown.

  Three views of ONE piece of JSON, so that whoever reads this in a year can tell
  where every value comes from:

    Steps    a card per step, in order: the analyzer (and the program it runs, with
             the version the desktop reported, if this IS the desktop), what it runs
             on, and which outputs land in which fields. "(not written)" is the
             normal answer for most outputs — a table gets the columns its owner
             wants. `+ field` makes a field shaped as the output wants it.
    JSON     the recipe as text, validated live, saved once — the escape hatch, as
             the report editor has.
    Summary  the recipe as sentences (`describe`) — documentation that cannot drift
             from the configuration, because it is derived from it.

  Every change writes the table's WHOLE tools config (`table.update { tools }`), one
  undoable step, refused before it is queued if the server would refuse it.
-->
<template>
  <section class="tools" :class="[`tool-${tool}`, { first: tool === 'file_drop' }]">
    <h4 v-if="tool === 'file_drop'">Desktop tools</h4>
    <label class="on">
      <input type="checkbox" :checked="!!recipe" @change="toggle(($event.target as HTMLInputElement).checked)" />
      <b>{{ TOOL_NAMES[tool] }}</b>
      <span class="hint">{{ HINTS[tool] }}</span>
    </label>

    <template v-if="recipe">
      <div class="views">
        <button v-for="v in VIEWS" :key="v.id" class="plain view" :class="{ on: view === v.id }" @click="view = v.id">{{ v.label }}</button>
      </div>

      <!-- ── Steps ── -->
      <div v-if="view === 'steps'" class="steps">
        <div v-for="(step, i) in recipe.steps" :key="i" class="step">
          <div class="step-head">
            <span class="n">{{ i + 1 }}</span>
            <b>{{ analyzerOf(step.analyzer)?.name ?? step.analyzer }}</b>
            <span class="prog" :title="analyzerOf(step.analyzer)?.how ?? ''">
              <template v-if="analyzerOf(step.analyzer)?.program">runs <code>{{ analyzerOf(step.analyzer)!.program }}</code><span v-if="versionOf(step.analyzer)" class="ver">{{ versionOf(step.analyzer) }}</span></template>
              <template v-else>built in</template>
            </span>
            <span class="grow" />
            <template v-if="!single">
              <button class="plain mini" :disabled="i === 0" title="Run earlier" @click="move(i, -1)">↑</button>
              <button class="plain mini" :disabled="i === recipe.steps.length - 1" title="Run later" @click="move(i, 1)">↓</button>
              <button class="plain mini" title="Remove this step" @click="removeStep(i)">×</button>
            </template>
          </div>
          <div class="how">{{ analyzerOf(step.analyzer)?.how }}</div>

          <div v-if="!single" class="runs-on">
            <span class="ro-label">Runs on</span>
            <span v-for="m in MEDIA" :key="m" class="chip" :class="{ on: mediaOn(step, m) }" @click="toggleMedia(i, m)">{{ m }}</span>
            <span class="ro-sep">·</span>
            <span v-for="k in KINDS" :key="k" class="chip kind" :class="{ on: kindOn(step, k) }" @click="toggleKind(i, k)">{{ k.replace('_', ' ') }}</span>
            <button v-if="step.runs_on" class="plain mini" title="Back to this analyzer's default" @click="resetRunsOn(i)">default</button>
            <span class="ro-sep">·</span>
            <span class="ro-label">when</span>
            <!-- An analyzer that reads the whole file (the waveform) is never run at a drop: one chip, nothing to choose. -->
            <span v-if="!MANUAL_ONLY.has(step.analyzer)" class="chip when" :class="{ on: !isManual(step) }" title="At the drop, in order" @click="setWhen(i, 'drop')">dropped</span>
            <span class="chip when" :class="{ on: isManual(step) }" :title="MANUAL_ONLY.has(step.analyzer) ? 'Only ever run from the record by hand (the ▶ on its field in the record tray): it reads the whole file' : 'Skipped at the drop; run from the record by hand (the ▶ in the record tray)'" @click="setWhen(i, 'manual')">asked for</span>
          </div>

          <div class="rows">
            <div v-for="out in analyzerOf(step.analyzer)?.outputs ?? []" :key="out.key" class="row" :title="out.note ?? ''">
              <span class="oname">{{ out.name }}<span v-if="isRequired(step.analyzer, out.key)" class="req" title="the tool cannot run without this">*</span></span>
              <span class="otype">{{ out.type.replace('structured:', '') }}</span>
              <select :value="step.map[out.key] ?? ''" @change="setMap(i, out.key, ($event.target as HTMLSelectElement).value)">
                <option value="">(not written)</option>
                <option v-for="f in accepting(out)" :key="f.id" :value="f.id">{{ f.name }}{{ f.type === 'link' ? ` (link → ${tableNameOf(f.options?.target_table_id)})` : '' }}</option>
              </select>
              <button v-if="!step.map[out.key] && !hasKey(out.key) && out.type !== 'link'" class="plain mini" title="make a field for this output and map it" @click="addField(i, out)">+ field</button>
              <span v-else-if="out.type === 'link' && !accepting(out).length" class="hint" title="Add a link field to the table that holds your file records (it needs a path column), then map this to it">make a link field first</span>
            </div>
          </div>
        </div>

        <!-- Hashes are not steps: nothing to add, nothing to map (contract/tools.ts). Said here so nobody looks for them. -->
        <div v-if="tool === 'file_drop'" class="hashes-note" :class="{ warn: !manifestMapped }">
          <b>Hashes</b>
          <span v-if="manifestMapped">Never automatic — reading a large file off the NAS takes minutes. A dropped file is matched to its record by size and modified date, kept in its Manifest. md5, xxh3 and sha256 run from a record (▶ on its Manifest) and are kept there too. Nothing to set up.</span>
          <span v-else>⚠ Map a <b>Manifest</b> field in the Filesystem step: it is where a file's size and date, and its checksums, are kept.</span>
        </div>

        <div v-if="!single" class="add">
          <select v-model="addId">
            <option value="">Add a step…</option>
            <option v-for="a in analyzersOf('file_drop')" :key="a.id" :value="a.id">{{ a.name }}{{ a.program ? ` (${a.program})` : '' }}</option>
          </select>
          <button class="plain" :disabled="!addId" @click="addStep">Add</button>
        </div>
      </div>

      <!-- ── JSON ── -->
      <div v-else-if="view === 'json'" class="json">
        <textarea v-model="draft" spellcheck="false" rows="16" @input="draftProblem = checkDraft()" />
        <div class="json-foot">
          <span v-if="draftProblem" class="problem">{{ draftProblem }}</span>
          <span v-else class="hint">valid</span>
          <span class="grow" />
          <button class="plain" :disabled="!!draftProblem || draft === current" @click="saveDraft">Save</button>
        </div>
      </div>

      <!-- ── Summary ── -->
      <div v-else class="summary">
        <p v-for="(line, i) in summary" :key="i">{{ line }}</p>
        <p v-if="tool === 'file_drop' && summary.length">{{ HASHES_SUMMARY }}</p>
        <p v-if="!summary.length" class="hint">No steps yet.</p>
      </div>
    </template>
    <p v-if="problem" class="problem">{{ problem }}</p>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { Store } from '../store';
import { fieldsOf } from '../state';
import { useSchemaActions } from '../schemaActions';
import { available, notice } from '../desktop';
import { analyzersOf, HASHES_SUMMARY, MANUAL_ONLY, KINDS, MEDIA, REQUIRED_BY_TOOL, TOOL_NAMES, analyzerOf, describe, fieldAccepts, isManual, pruneTools, runsOnOf, toolsProblem, type Kind, type Media, type Output, type Recipe, type Step, type TablesTools, type ToolId } from '../../contract/tools';

const props = withDefaults(defineProps<{ store: Store; tableId: string; tool?: ToolId }>(), { tool: 'file_drop' });
const HINTS: Record<ToolId, string> = {
  file_drop: 'files dropped onto this table in the desktop app become records, filled in by the steps below',
  resolve: 'in the desktop app, right-click a record → “Ingest info from Resolve…”: what the running Resolve says about one timeline is written onto it, as mapped below',
};
/** The Resolve tool's recipe is its one step: no ordering, adding, "runs on" or "when". */
const single = computed(() => props.tool === 'resolve');
const actions = useSchemaActions(props.store);

type ViewId = 'steps' | 'json' | 'summary';
const VIEWS: Array<{ id: ViewId; label: string }> = [{ id: 'steps', label: 'Steps' }, { id: 'json', label: 'JSON' }, { id: 'summary', label: 'Summary' }];
const view = ref<ViewId>('steps');
const problem = ref('');
const addId = ref('');

const table = computed(() => props.store.state.tables.get(props.tableId));
const fields = computed(() => fieldsOf(props.store.state, props.tableId));
const tools = computed(() => (table.value?.tools ?? {}) as Partial<TablesTools>);
const recipe = computed<Recipe | undefined>(() => tools.value[props.tool]);
const current = computed(() => JSON.stringify(recipe.value ?? null, null, 2));
const versions = computed(() => available.value?.analyzers ?? {});
const versionOf = (id: string) => versions.value[id] ?? '';
const summary = computed(() => recipe.value ? describe(recipe.value, fields.value, versions.value) : []);

const accepting = (out: Output) => fields.value.filter((f) => fieldAccepts(out, f));
/** A vocabulary output may land in a LINK (contract/vocab.ts `resolveRow`): say where it leads. */
const tableNameOf = (id: unknown) => props.store.state.tables.get(String(id ?? ''))?.name ?? '?';
const hasKey = (key: string) => fields.value.some((f) => f.key === key);
const isRequired = (analyzer: string, key: string) => REQUIRED_BY_TOOL[props.tool].some((r) => r.analyzer === analyzer && r.key === key);
const mediaOn = (step: Step, m: Media) => { const r = runsOnOf(step); return !r.media || r.media.includes(m); };
const kindOn = (step: Step, k: Kind) => { const r = runsOnOf(step); return !r.kind || r.kind.includes(k); };

function write(next: Recipe) {
  // Stale mappings (a deleted field, an output renamed across versions) are dropped
  // and named, rather than refusing every edit until the tool is re-added.
  const pruned = pruneTools({ ...tools.value, [props.tool]: next } as TablesTools, fields.value);
  for (const d of pruned.dropped) notice(`Recipe: dropped a stale mapping — ${d}`, 'warn');
  problem.value = actions.setTools(props.tableId, pruned.tools) ?? '';
}
function edit(fn: (r: Recipe) => void) {
  const next: Recipe = JSON.parse(JSON.stringify(recipe.value));
  fn(next);
  write(next);
}
function toggle(on: boolean) {
  problem.value = (on ? actions.enableTool(props.tableId, props.tool) : actions.disableTool(props.tableId, props.tool)) ?? '';
}
function setMap(i: number, key: string, fieldId: string) {
  edit((r) => { if (fieldId) r.steps[i].map[key] = fieldId; else delete r.steps[i].map[key]; });
}
function addField(i: number, out: Output) {
  const made = actions.addToolFields(props.tableId, [out]);
  if (made[out.key]) setMap(i, out.key, made[out.key]);
}
function move(i: number, d: number) { edit((r) => { const [s] = r.steps.splice(i, 1); r.steps.splice(i + d, 0, s); }); }
function removeStep(i: number) { edit((r) => { r.steps.splice(i, 1); }); }
function addStep() { if (!addId.value) return; edit((r) => { r.steps.push({ analyzer: addId.value, ...(MANUAL_ONLY.has(addId.value) ? { when: 'manual' as const } : {}), map: {} }); }); addId.value = ''; }

// "Runs on" chips: a click MATERIALISES the analyzer's default into an explicit
// runs_on, then toggles the one value — so the JSON shows what was meant. A list
// that covers everything is dropped again (no constraint).
function toggleMedia(i: number, m: Media) {
  edit((r) => {
    const step = r.steps[i];
    const cur = runsOnOf(step);
    const list = cur.media ? [...cur.media] : [...MEDIA];
    const next = list.includes(m) ? list.filter((x) => x !== m) : [...list, m];
    step.runs_on = { ...cur };
    if (next.length === MEDIA.length) delete step.runs_on.media; else step.runs_on.media = next;
  });
}
function toggleKind(i: number, k: Kind) {
  edit((r) => {
    const step = r.steps[i];
    const cur = runsOnOf(step);
    const list = cur.kind ? [...cur.kind] : [...KINDS];
    const next = list.includes(k) ? list.filter((x) => x !== k) : [...list, k];
    step.runs_on = { ...cur };
    if (next.length === KINDS.length) delete step.runs_on.kind; else step.runs_on.kind = next;
  });
}
function resetRunsOn(i: number) { edit((r) => { delete r.steps[i].runs_on; }); }
const manifestMapped = computed(() => !!recipe.value?.steps.some((st) => st.analyzer === 'filesystem' && 'manifest' in st.map && fields.value.some((f) => f.id === st.map.manifest)));
function setWhen(i: number, when: 'drop' | 'manual') { edit((r) => { if (when === 'manual') r.steps[i].when = 'manual'; else delete r.steps[i].when; }); }

/* ── JSON view: a draft, validated live, saved once ── */
const draft = ref(current.value);
const draftProblem = ref('');
watch(current, (c) => { draft.value = c; draftProblem.value = ''; });
function checkDraft(): string {
  try {
    const parsed = JSON.parse(draft.value);
    return toolsProblem({ ...tools.value, [props.tool]: parsed }, fields.value) ?? '';
  } catch (e) { return `not JSON: ${(e as Error).message}`; }
}
function saveDraft() { if (!checkDraft()) write(JSON.parse(draft.value)); }
</script>

<style scoped>
.tools { margin-top: 12px; }
.tools.first { padding-top: 10px; border-top: 1px solid var(--border-main); }
h4 { margin: 0 0 6px; font-size: 12px; color: var(--text-secondary); }
.on { display: flex; gap: 8px; align-items: baseline; cursor: pointer; }
.hint { color: var(--text-faint); font-size: 11px; }
.views { display: flex; gap: 4px; margin: 8px 0 6px 20px; }
.view.on { color: var(--accent); border-color: var(--accent); }
.steps { margin-left: 20px; }
.step { border: 1px solid var(--border-main); border-radius: 6px; padding: 8px 10px; margin-bottom: 8px; background: var(--controls-bg); }
.step-head { display: flex; align-items: center; gap: 8px; }
.n { display: inline-block; min-width: 18px; height: 18px; line-height: 18px; text-align: center; border-radius: 9px; background: var(--border-main); font-size: 11px; color: var(--text-secondary); }
.prog { color: var(--text-muted); font-size: 11px; }
.prog code { font-size: 11px; }
.prog .ver { margin-left: 0.35em; }
.grow { flex: 1; }
.how { color: var(--text-faint); font-size: 11px; margin: 2px 0 6px 26px; }
.runs-on { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; margin: 0 0 6px 26px; }
.ro-label { color: var(--text-muted); font-size: 11px; margin-right: 4px; }
.ro-sep { color: var(--text-faint); }
.chip { font-size: 10px; padding: 1px 7px; border-radius: 10px; border: 1px solid var(--border-main); color: var(--text-faint); cursor: pointer; user-select: none; }
.chip.on { color: var(--text-primary); border-color: var(--accent); background: color-mix(in srgb, var(--accent) 18%, transparent); }
.rows { margin-left: 26px; }
.row { display: grid; grid-template-columns: 1fr 70px 160px auto; gap: 6px; align-items: center; font-size: 12px; padding: 1px 0; }
.oname { color: var(--text-primary); }
.req { color: var(--accent); margin-left: 2px; }
.hashes-note { display: flex; gap: 8px; align-items: baseline; margin: 8px 0; padding: 6px 8px; border-radius: 6px; background: var(--bg-well); color: var(--text-muted); font-size: 12px; line-height: 1.4; }
.hashes-note b { color: var(--text-primary); }
.hashes-note.warn { color: var(--notice-warn); }
.hint-cell { color: var(--text-faint); font-size: 11px; grid-column: 3 / 5; }
.otype { color: var(--text-faint); font-size: 10px; }
select { border: 1px solid var(--border-main); border-radius: 4px; padding: 2px 4px; font: inherit; font-size: 11px; min-width: 0; }
.add { display: flex; gap: 6px; align-items: center; }
.plain { background: none; border: 1px solid var(--border-main); color: var(--text-secondary); border-radius: 4px; cursor: pointer; font: inherit; padding: 2px 8px; }
.plain:disabled { opacity: 0.4; cursor: default; }
.mini { font-size: 10px; padding: 1px 6px; }
.plain:not(:disabled):hover { color: var(--accent); border-color: var(--accent); }
.json { margin-left: 20px; }
.json textarea { width: 100%; font: 11px/1.4 ui-monospace, monospace; background: var(--bg-app); color: var(--text-primary); border: 1px solid var(--border-main); border-radius: 4px; padding: 6px; resize: vertical; }
.json-foot { display: flex; align-items: center; gap: 8px; margin-top: 4px; }
.summary { margin-left: 20px; font-size: 12px; }
.summary p { margin: 4px 0; }
.problem { color: var(--danger); font-size: 12px; margin: 6px 0 0; }
</style>
