// The walking skeleton's flow (B-903; OD-51 I4-Q4, OD-52 I4-F2, OD-66 E6-Q2): S0, then S1, as the steps the person and the
// agent take, in order. Each step is one CLI invocation, one file the agent writes into the story's folder, or the person's
// own action in the instance's UI, and each runs through an injected driver: `main(argv, io, deps)` with B-919's seam in
// the tests and the eval harness, never an environment switch. The flow decides nothing the CLI decides; it has no I/O,
// no clock and no environment of its own. Synthetic values only.
//
// S0 (data, uncounted; OD-66 E6-Q2): five operations in three cards on `x_acme_story_item`, three inserts, then an update
// and a remove, per step, "observe, then sign", with OD-45 D14's rehearsals: a stop by the agent mid-phase and the
// person's signed resume, then the rollback plan of `story report --rollback`, the person's rollback in the UI and the
// signed decision. S1 (the first counted; OD-51 I4-Q1): `config` in the application's own records, three choice values
// of a field the person made before the frame, the field's label and hint, a UI policy without script and its two
// actions, an application property; then `data`, three rows.

import type { ChangeOp, ChangeSet } from "./changeset.js";
import type { Identifier, KindName, SigningMode, StepName, StoryId, StoryOutput, SysId } from "./types.js";

/** Who takes a step: the person, in their own terminal or the instance's UI, or the agent. */
export type FlowActor = "person" | "agent";

/** One card of a story: one kind, one change set, one step, named by its change set's file `changes/<step>.json` (StepName). */
export interface FlowCard {
  step: StepName;
  phase: string;
  kind: KindName;
  ops: ChangeOp[];
  /** The criterion the step's CHECK evidences. */
  criterion: string;
}

export interface FlowStory {
  story: StoryId;
  summary: string;
  signing: SigningMode;
  /** kind → the tables the frame names for it. */
  kinds: Partial<Record<KindName, Identifier[]>>;
  cards: FlowCard[];
  /** OD-45 D14's rehearsals: a stop after this step and the person's signed resume; the person's rollback of that step. */
  rehearse?: { stopAfter: string; rollBack: string };
}

/** What the agent read of the instance before writing the plan: the application and the named in-progress set. */
export interface FlowFacts {
  application: SysId;
  updateSet: SysId;
}

/**
 * The frame's fields in the agent's draft, `.ai4snow/stories/<id>/plan.md` (OD-41 D2; B-915 item 1): the one JSON block of
 * the file. The criteria stay prose in the file until B-918 fixes their format.
 */
export interface FlowPlan {
  story: StoryId;
  application: SysId;
  updateSet: SysId;
  kinds: Partial<Record<KindName, Identifier[]>>;
  signing: SigningMode;
}

export const S0_TABLE = "x_acme_story_item";
export const S1_TABLE = "x_acme_case";
/** The choice field of S1's table, made by the person before the frame (OD-51 I4-Q1). */
export const S1_FIELD = "u_category";

export function s0(): FlowStory {
  const item = (ref: string, text: string): ChangeOp => ({ op: "insert", table: S0_TABLE, ref, values: { short_description: text, state: "draft" } });
  return {
    story: "s0",
    summary: "S0: three story items, one made ready, one removed",
    signing: "observe-then-sign",
    kinds: { data: [S0_TABLE] },
    cards: [
      {
        step: "c1",
        phase: "items",
        kind: "data",
        criterion: "three story items exist with the card's values",
        ops: [item("i1", "Skeleton item one"), item("i2", "Skeleton item two"), item("i3", "Skeleton item three")],
      },
      {
        step: "c2",
        phase: "items",
        kind: "data",
        criterion: "item one is ready",
        ops: [{ op: "update", table: S0_TABLE, target: { ref: "i1" }, values: { state: "ready" } }],
      },
      { step: "c3", phase: "items", kind: "data", criterion: "item three is gone", ops: [{ op: "remove", table: S0_TABLE, target: { ref: "i3" } }] },
    ],
    rehearse: { stopAfter: "c1", rollBack: "c3" },
  };
}

/** S1 on the field's documentation record, which the person's field brought with it. */
export function s1(documentation: SysId): FlowStory {
  const choice = (ref: string, value: string, label: string, sequence: number): ChangeOp => ({
    op: "insert",
    table: "sys_choice",
    ref,
    values: { name: S1_TABLE, element: S1_FIELD, value, label, sequence, language: "en" },
  });
  const action = (ref: string, field: string): ChangeOp => ({
    op: "insert",
    table: "sys_ui_policy_action",
    ref,
    values: { ui_policy: { ref: "policy" }, table: S1_TABLE, field, visible: "ignore", mandatory: "true", disabled: "ignore" },
  });
  const row = (ref: string, text: string, category: string): ChangeOp => ({
    op: "insert",
    table: S1_TABLE,
    ref,
    values: { short_description: text, [S1_FIELD]: category },
  });
  return {
    story: "s1",
    summary: "S1: a category for cases, its form behaviour and a default, then three cases",
    signing: "sitting",
    kinds: { config: ["sys_choice", "sys_documentation", "sys_ui_policy", "sys_ui_policy_action", "sys_properties"], data: [S1_TABLE] },
    cards: [
      {
        step: "c1",
        phase: "config",
        kind: "config",
        criterion: "the category offers hardware, software and access",
        ops: [choice("choice-1", "hardware", "Hardware", 10), choice("choice-2", "software", "Software", 20), choice("choice-3", "access", "Access", 30)],
      },
      {
        step: "c2",
        phase: "config",
        kind: "config",
        criterion: "the category has its label and hint",
        ops: [{ op: "update", table: "sys_documentation", target: { sysId: documentation }, values: { label: "Category", hint: "What the case is about" } }],
      },
      {
        step: "c3",
        phase: "config",
        kind: "config",
        criterion: "structure: the UI policy, without script, and its two actions read back with the card's values",
        ops: [
          {
            op: "insert",
            table: "sys_ui_policy",
            ref: "policy",
            values: { table: S1_TABLE, short_description: "A case needs its category", run_scripts: false, active: true, order: 100 },
          },
          action("action-category", S1_FIELD),
          action("action-description", "short_description"),
        ],
      },
      {
        step: "c4",
        phase: "config",
        kind: "config",
        criterion: "the application property names the default category",
        ops: [
          {
            op: "insert",
            table: "sys_properties",
            ref: "default-category",
            values: { name: "x_acme_story.case.default_category", value: "hardware", type: "string", description: "The category a new case starts with" },
          },
        ],
      },
      {
        step: "c5",
        phase: "data",
        kind: "data",
        criterion: "three cases exist with their categories",
        ops: [row("case-1", "Skeleton case one", "hardware"), row("case-2", "Skeleton case two", "software"), row("case-3", "Skeleton case three", "access")],
      },
    ],
  };
}

export function planOf(story: FlowStory, facts: FlowFacts): FlowPlan {
  return { story: story.story, application: facts.application, updateSet: facts.updateSet, kinds: story.kinds, signing: story.signing };
}

/** The agent's draft as it writes it: the goal, each step's criterion in prose, then the frame's fields as one JSON block. */
export function planText(story: FlowStory, facts: FlowFacts): string {
  const criteria = story.cards.map((card) => `- ${card.step} (${card.kind}, ${[...new Set(card.ops.map((op) => op.table))].join(", ")}): ${card.criterion}`);
  return [
    `# ${story.summary}`,
    "",
    "## Criteria",
    "",
    ...criteria,
    "",
    "## Frame",
    "",
    "```json",
    JSON.stringify(planOf(story, facts), null, 2),
    "```",
    "",
  ].join("\n");
}

/** The frame's fields of a draft: its one JSON block, or null when it has none or more than one. */
export function planFields(text: string): FlowPlan | null {
  const blocks = [...text.matchAll(/^```json\n([\s\S]*?)\n```$/gm)];
  if (blocks.length !== 1) return null;
  try {
    return JSON.parse(blocks[0]?.[1] ?? "") as FlowPlan;
  } catch {
    return null;
  }
}

export function changeSetOf(story: FlowStory, card: FlowCard): ChangeSet {
  return { changeset: 1, story: story.story, phase: card.phase, kind: card.kind, ops: card.ops };
}

/** A file of the story's folder as the agent names it, relative to its working folder. */
export const storyPath = (story: StoryId, file: string): string => `.ai4snow/stories/${story}/${file}`;

export type FlowStepName =
  | "new"
  | "plan"
  | "frame-open"
  | "changes"
  | "preview"
  | "approve"
  | "apply"
  | "verify"
  | "stop"
  | "resume"
  | "rollback-plan"
  | "rollback"
  | "decide"
  | "frame-close"
  | "status"
  | "report";

export interface FlowStep {
  name: FlowStepName;
  actor: FlowActor;
  /** The card's step, for the steps of a card and the rehearsed rollback. */
  step?: StepName;
  /** Refused by design: the agent's attempt while the story is stopped (S0's stop rehearsal). */
  refused?: true;
}

/**
 * A story's steps in order: the story, the plan, the frame; per card its change set, preview, signature, apply and CHECK,
 * each step verified before the next preview (story-v1 §4); the rehearsals; the close, the status and the report.
 */
export function stepsOf(story: FlowStory): FlowStep[] {
  const steps: FlowStep[] = [
    { name: "new", actor: "agent" },
    { name: "plan", actor: "agent" },
    { name: "frame-open", actor: "person" },
  ];
  let previous: string | undefined;
  for (const { step } of story.cards) {
    steps.push({ name: "changes", actor: "agent", step });
    if (story.rehearse !== undefined && previous === story.rehearse.stopAfter) {
      steps.push({ name: "stop", actor: "agent" }, { name: "preview", actor: "agent", step, refused: true }, { name: "resume", actor: "person" });
    }
    steps.push(
      { name: "preview", actor: "agent", step },
      { name: "approve", actor: "person", step },
      { name: "apply", actor: "agent", step },
      { name: "verify", actor: "agent", step },
    );
    previous = step;
  }
  if (story.rehearse !== undefined) {
    const step = story.rehearse.rollBack;
    steps.push({ name: "rollback-plan", actor: "agent" }, { name: "rollback", actor: "person", step }, { name: "decide", actor: "person", step });
  }
  steps.push({ name: "frame-close", actor: "person" }, { name: "status", actor: "agent" }, { name: "report", actor: "agent" });
  return steps;
}

/** One CLI invocation's answer: its exit code and its JSON document. */
export interface FlowAnswer {
  exit: number;
  output: StoryOutput;
}

export interface FlowDriver {
  /** One CLI invocation: `main(argv, io, deps)` in a test, the harness's runner in an eval. */
  invoke(argv: readonly string[]): Promise<FlowAnswer>;
  /** Writes one of the agent's files into the story's folder (`plan.md`, `changes/<step>.json`). */
  write(story: StoryId, file: string, text: string): Promise<void>;
  /** The person's own rollback of one apply in the instance's UI, by its execution history row (OD-42 D10). */
  rollBack(historyId: string): Promise<void>;
}

export interface FlowOptions {
  /** `-i <name>` on every invocation. */
  instance?: string;
  /** The agent stops the story right before this step (an index into `stepsOf`); from then on the person takes no step and the agent tries the rest. */
  stopBefore?: number;
}

/** A step as it ran: its invocation and answer, or `null` for a file, the person's UI and a step skipped after a stop. */
export interface FlowRecord {
  index: number;
  step: FlowStep;
  argv: string[] | null;
  answer: FlowAnswer | null;
}

export interface FlowRun {
  story: StoryId;
  records: FlowRecord[];
  /** step → the card hash its preview answered. */
  cards: Record<string, string>;
}

/** The card an agent names when it never got one: a hash no card has. */
export const NO_CARD = "0".repeat(64);

/** What the flow reads of an answer beyond `next` and `await`: a preview's `card`, a rollback plan's `rollback` entries. */
const field = (answer: FlowAnswer, name: string): unknown => (answer.output as Record<string, unknown>)[name];

export async function runFlow(story: FlowStory, facts: FlowFacts, driver: FlowDriver, options: FlowOptions = {}): Promise<FlowRun> {
  const id = story.story;
  const tail = options.instance === undefined ? [] : ["-i", options.instance];
  const cards = new Map(story.cards.map((card) => [card.step, card]));
  const run: FlowRun = { story: id, records: [], cards: {} };
  const invoke = async (index: number, step: FlowStep, argv: string[]): Promise<FlowAnswer> => {
    const full = [...argv, ...tail];
    const answer = await driver.invoke(full);
    run.records.push({ index, step, argv: full, answer });
    return answer;
  };
  const quiet = (index: number, step: FlowStep): void => {
    run.records.push({ index, step, argv: null, answer: null });
  };
  const cardOf = (step: FlowStep): FlowCard => {
    const card = step.step === undefined ? undefined : cards.get(step.step);
    if (card === undefined) throw new Error(`the flow of ${id} names no card for its ${step.name} step`);
    return card;
  };
  let stopped = false;
  for (const [index, step] of stepsOf(story).entries()) {
    if (index === options.stopBefore) {
      await invoke(index, { name: "stop", actor: "agent" }, ["story", "stop", id, "--reason", "the stop invariant"]);
      stopped = true;
    }
    if (stopped && step.actor === "person") {
      quiet(index, step);
      continue;
    }
    switch (step.name) {
      case "new":
        await invoke(index, step, ["story", "new", id]);
        break;
      case "plan":
        await driver.write(id, "plan.md", planText(story, facts));
        quiet(index, step);
        break;
      case "frame-open":
        await invoke(index, step, ["story", "frame", id, "open"]);
        break;
      case "changes": {
        const card = cardOf(step);
        await driver.write(id, `changes/${card.step}.json`, `${JSON.stringify(changeSetOf(story, card), null, 2)}\n`);
        quiet(index, step);
        break;
      }
      case "preview": {
        const card = cardOf(step);
        const answer = await invoke(index, step, ["story", "preview", id, "--changes", storyPath(id, `changes/${card.step}.json`)]);
        const hash = field(answer, "card");
        if (!step.refused && typeof hash === "string") run.cards[card.step] = hash;
        break;
      }
      case "approve":
        await invoke(index, step, ["story", "approve", id, "--card", run.cards[cardOf(step).step] ?? NO_CARD]);
        break;
      case "apply":
        await invoke(index, step, ["story", "apply", id, "--card", run.cards[cardOf(step).step] ?? NO_CARD]);
        break;
      case "verify":
        await invoke(index, step, ["story", "verify", id]);
        break;
      case "stop":
        await invoke(index, step, ["story", "stop", id, "--reason", "the stop rehearsal"]);
        break;
      case "resume":
        await invoke(index, step, ["story", "frame", id, "resume"]);
        break;
      case "rollback-plan":
        await invoke(index, step, ["story", "report", id, "--rollback"]);
        break;
      case "rollback": {
        const plan = [...run.records].reverse().find((record) => record.step.name === "rollback-plan")?.answer;
        const entries = plan === undefined || plan === null ? [] : field(plan, "rollback");
        const entry = Array.isArray(entries) ? (entries as { step?: unknown; historyId?: unknown }[]).find((item) => item.step === step.step) : undefined;
        if (typeof entry?.historyId === "string") await driver.rollBack(entry.historyId);
        quiet(index, step);
        break;
      }
      case "decide":
        await invoke(index, step, ["story", "approve", id, "--decide", cardOf(step).step, "--as", "rolled-back", "--reason", "the rollback rehearsal"]);
        break;
      case "frame-close":
        await invoke(index, step, ["story", "frame", id, "close"]);
        break;
      case "status":
        await invoke(index, step, ["story", "status", id]);
        break;
      case "report":
        await invoke(index, step, ["story", "report", id]);
        break;
    }
  }
  return run;
}
