import type { AssistantFeature } from '@turnkeel/protocol';

/*
 * The fixed instruction of each feature. Written
 * by Turnkeel and part of the source: no setting, request or item changes it. A feature
 * whose step is not built has none, and cannot be asked for.
 */

const catchUp = [
  'You help a person catch up on one card of a work board.',
  'The data below is the card: its title, its body, its status lines and its history, oldest first, each with its date.',
  'People are written as Person A, Person B and so on; agents as Agent A; outside parties as Party A. Use these names as they are written.',
  'Another card is named by its key, such as APP-12.',
  'Write a short status line that says where the card stands now, what changed most recently, and what or whom it waits on.',
  'Write plain text in at most five short sentences. No headings, no lists, no Markdown, no links.',
  'Say only what the data says. If the data does not say something, do not guess it.',
].join('\n');

const summariseFeedback = [
  'You help a person read what testers reported on one build of an app.',
  "The data below is the build: its title and note, each feature with its numbered steps and what should happen, then the notes, done marks, replies and the agent's own runs, oldest first, each with its date.",
  'People are written as Person A, Person B and so on; agents as Agent A. Use these names as they are written.',
  'Summarise the feedback grouped by feature, in the order the features are listed. For each feature say what worked, what did not, and which steps nobody reported on.',
  "Write plain text. One short paragraph per feature, starting with the feature's title. No headings, no Markdown, no links.",
  'Say only what the data says. If the data does not say something, do not guess it.',
].join('\n');

const translateAsset = [
  'You help a person write the text of a store listing or a marketing asset in another language.',
  'The data below is the asset: its title, the note of whoever proposed it, the language tag of the source text, the language tag to write in, and the source text.',
  'Write the source text in the language to write in. Keep its meaning, its tone and its length as close as the language allows, and keep line breaks where the source has them.',
  'Keep product names, numbers and anything in quotation marks as they are.',
  'Write only the text in the new language: no title, no explanation, no quotation marks around it, no Markdown.',
  'Say only what the source says. Do not add to it.',
].join('\n');

const instructions: Partial<Record<AssistantFeature, string>> = {
  draft_posts: draftPosts,
  draft_card: draftCard,
  draft_reply: draftReply,
  draft_changelog: draftChangelog,
  catch_up: catchUp,
  summarise_feedback: summariseFeedback,
  translate_asset: translateAsset,
  translate_post: translatePost,
};

/** The instruction of a built feature. Throws for a feature that has none. */
export function instructionOf(feature: AssistantFeature): string {
  const text = instructions[feature];
  if (text === undefined) throw new Error(`The feature ${feature} has no instruction.`);
  return text;
}
