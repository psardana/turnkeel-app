import {
  HUMAN_TEXT_NOTICE,
  type AgentChecklistItem,
  type AgentLabel,
  type AgentMilestone,
  type Calendar,
  type ChecklistItem,
  type EpicBrief,
  type Gantt,
  type Label,
  type LabelTag,
  type Milestone,
  type MilestoneBrief,
  type Plan,
  type PlanCard,
  type PlanGate,
  type RecurrenceRule,
  type Timeline,
} from '@turnkeel/protocol';
import { BY_A_PERSON, BY_OUTSIDE, BY_UNKNOWN, byFile, marked, wrap } from './present.js';

/*
 * Planning's human text as it reaches an agent token: a checklist item's
 * text by its author marker; milestone names and descriptions, label names and the
 * templates of recurrence rules always. A milestone or a label has no recorded author of
 * its name, so its `by` says so.
 */

export function labelTagForAgent(tag: LabelTag) {
  return { ...tag, name: wrap(tag.name, BY_UNKNOWN) };
}

/** An epic's name as an agent reads it: plain when an agent wrote it last. */
export function epicBriefForAgent(brief: EpicBrief) {
  return { ...brief, name: marked(brief.name, brief.textBy) };
}

export function milestoneBriefForAgent(brief: MilestoneBrief) {
  return { ...brief, name: wrap(brief.name, BY_UNKNOWN) };
}

export function checklistItemForAgent(item: ChecklistItem): AgentChecklistItem {
  return { ...item, text: marked(item.text, item.textBy) };
}

export function milestoneForAgent(milestone: Milestone): AgentMilestone {
  return {
    ...milestone,
    name: wrap(milestone.name, BY_UNKNOWN),
    description: milestone.description === null ? null : wrap(milestone.description, BY_UNKNOWN),
  };
}

export function labelForAgent(label: Label): AgentLabel {
  return { ...label, name: wrap(label.name, BY_UNKNOWN) };
}

export function planForAgent(plan: Plan) {
  return {
    milestones: plan.milestones.map((milestone) => ({
      ...milestoneForAgent(milestone),
      progress: milestone.progress,
    })),
    labels: plan.labels.map(labelForAgent),
    notice: HUMAN_TEXT_NOTICE,
  };
}

/** A rule's template is a person's text, wrapped whoever reads it. */
export function recurrenceRuleForAgent(rule: RecurrenceRule) {
  const by = rule.textBy === 'outside' ? BY_OUTSIDE : BY_A_PERSON;
  const { template } = rule;
  return {
    ...rule,
    template: {
      ...template,
      title: wrap(template.title, by),
      body: wrap(template.body, by),
      area: template.area === null ? null : wrap(template.area, by),
      checklist: template.checklist.map((text) => wrap(text, by)),
    },
  };
}

function planCardForAgent(card: PlanCard, titleBy: ReadonlyMap<string, string>) {
  const marker = (titleBy.get(card.id) ?? 'user') as 'user' | 'outside' | 'agent' | 'system';
  return { ...card, title: marked(card.title, marker), labels: card.labels.map(labelTagForAgent) };
}

function planGateForAgent(gate: PlanGate, files: ReadonlyMap<string, string>) {
  const label = byFile(files.get(gate.id) ?? '');
  return { ...gate, title: wrap(gate.title, label), area: wrap(gate.area, label) };
}

function planMilestoneForAgent<T extends { name: string; description: string | null }>(m: T) {
  return {
    ...m,
    name: wrap(m.name, BY_UNKNOWN),
    description: m.description === null ? null : wrap(m.description, BY_UNKNOWN),
  };
}

/** What wrapping a view's items needs that the items do not carry. */
export interface PlanAuthors {
  readonly titleBy: ReadonlyMap<string, string>;
  readonly gateFiles: ReadonlyMap<string, string>;
}

export function calendarForAgent(calendar: Calendar, authors: PlanAuthors) {
  return {
    ...calendar,
    cards: calendar.cards.map((card) => planCardForAgent(card, authors.titleBy)),
    gates: calendar.gates.map((gate) => planGateForAgent(gate, authors.gateFiles)),
    milestones: calendar.milestones.map(planMilestoneForAgent),
    // A post's title goes with its marker, which the Calendar does not carry: wrapped.
    posts: calendar.posts.map((post) => ({
      ...post,
      title: post.title === null ? null : wrap(post.title, BY_UNKNOWN),
      channel: wrap(post.channel, BY_UNKNOWN),
    })),
    notice: HUMAN_TEXT_NOTICE,
  };
}

export function timelineForAgent(timeline: Timeline, authors: PlanAuthors) {
  return {
    ...timeline,
    milestones: timeline.milestones.map((milestone) => ({
      ...planMilestoneForAgent(milestone),
      cards: milestone.cards.map((card) => planCardForAgent(card, authors.titleBy)),
      gates: milestone.gates.map((gate) => planGateForAgent(gate, authors.gateFiles)),
      builds: milestone.builds.map((build) => ({ ...build, title: wrap(build.title, BY_UNKNOWN) })),
      // A gate file's path is the repository's text: the file is its own author.
      gateFiles: milestone.gateFiles.map((path) => wrap(path, byFile(path))),
    })),
    none: {
      cards: timeline.none.cards.map((card) => planCardForAgent(card, authors.titleBy)),
      gates: timeline.none.gates.map((gate) => planGateForAgent(gate, authors.gateFiles)),
    },
    notice: HUMAN_TEXT_NOTICE,
  };
}

export function ganttForAgent(gantt: Gantt, authors: PlanAuthors) {
  return {
    ...gantt,
    rows: gantt.rows.map((row) => ({
      ...planCardForAgent(row, authors.titleBy),
      startsBeforeDue: row.startsBeforeDue,
    })),
    notOnChart: gantt.notOnChart.map((card) => planCardForAgent(card, authors.titleBy)),
    notice: HUMAN_TEXT_NOTICE,
  };
}
