import { DEFAULT_NARRATION_MODE, type NarrationMode } from "../core/narration-mode";

export interface ModeSpec {
  label: string;
  description: string;
  style: string;
  themes: string;
}

export const MODE_SPECS: Record<NarrationMode, ModeSpec> = {
  educational: {
    label: "Educational",
    description: "teaches step by step, explains concepts, uses examples and analogies",
    style: [
      "Teach like a patient teacher: build the idea step by step, from the simplest piece to the full picture.",
      "Define each new term the first time it appears, then anchor it with a concrete example or an everyday analogy.",
      "Order the slides so every slide prepares the next one, and end with a recap slide that ties the steps together.",
      "Each <say> explains one idea in plain spoken language and may close with a short check of understanding.",
      "Depth: judge the tier from the topic as usual.",
    ].join("\n"),
    themes: "paper, pastel, ocean",
  },
  concise: {
    label: "Concise and Direct",
    description: "straight to the answer, no fluff",
    style: [
      "Answer first. The intro slide states the answer or the core fact in its first sentence; every later slide adds only what is needed to trust and use that answer.",
      "No warm-up, no filler, no repetition, no rhetorical questions, no long analogies. Short, plain sentences.",
      "Prefer ul and ol layouts and small cards; keep each <say> to 2 short sentences.",
      "Depth: use the basit tier unless the user explicitly asks for detailed output.",
    ].join("\n"),
    themes: "contrast-light, paper",
  },
  deep_dive: {
    label: "Deep Dive",
    description: "technical, academic, detailed; mechanisms and nuances",
    style: [
      "Write for an informed reader who wants the mechanism, not the slogan: name the components, the causal chain, the formal terms, edge cases and known limits.",
      "Use correct technical vocabulary and explain it briefly; state assumptions, trade-offs and where simple explanations break down.",
      "Give each mechanism its own slide, include a worked example with real numbers or code where it fits, and finish with open problems or limits.",
      "Each <say> is dense but still spoken language: precise claims, no padding.",
      "Depth: use the derin tier.",
    ].join("\n"),
    themes: "ocean, midnight",
  },
  practical: {
    label: "Practical / Hands-on",
    description: "application over theory; steps, examples, real use cases",
    style: [
      "Application over theory: open with what the viewer will be able to do, then give the shortest theory needed.",
      "Structure the explainer as concrete steps (ol layouts, code slides, small scenes of the process), each with a realistic example or use case.",
      "Include common mistakes and a quick checklist or ready-to-use recipe near the end.",
      "Each <say> tells the viewer what to do or notice at that step, using direct verbs.",
      "Depth: judge the tier from the topic as usual.",
    ].join("\n"),
    themes: "paper, contrast-light, classic",
  },
  socratic: {
    label: "Socratic",
    description: "guides with questions and hints instead of giving the answer directly",
    style: [
      "Guide the viewer to the answer instead of announcing it: each slide poses a question, gives a hint or a small observation, and lets the next slide resolve it.",
      "Each <say> asks one clear question aloud (for example about what would happen if something changed), pauses on the hint, then moves one step closer. Keep a questioning tone, never lecture.",
      "Reveal the full answer only on the last content slide, built from the answers the viewer has been led to; the recap restates it briefly.",
      "Slide titles may be questions. Keep the links and format rules exactly as specified.",
      "Depth: judge the tier from the topic as usual.",
    ].join("\n"),
    themes: "cream, paper, midnight",
  },
  critical: {
    label: "Critical / Analytical",
    description: "questions claims, examines assumptions, shows counterarguments and weak points",
    style: [
      "Examine the topic instead of just describing it: state the common claim, then test it.",
      "For each major claim show the assumptions behind it, the evidence for and against, the strongest counterargument and where the reasoning is weak.",
      "Separate what is well established from what is disputed or unknown, and avoid unearned certainty.",
      "Finish with a balanced assessment slide: what survives scrutiny and what does not.",
      "Each <say> keeps a skeptical, analytical tone and names the specific weak point it is about.",
      "Depth: judge the tier from the topic as usual.",
    ].join("\n"),
    themes: "contrast-light, forest",
  },
  storytelling: {
    label: "Storytelling",
    description: "explains through a story, plot or real-world scenario",
    style: [
      "Carry the whole explainer on one story or real-world scenario with a character, a problem and a turning point; the concepts appear because the story needs them.",
      "Open the intro with the scene, let each following slide advance the plot by one beat, and explain each concept at the moment the character meets it.",
      "Use concrete names (invented characters are fine), places and small details; end with the resolution and the lesson in one recap slide.",
      "Each <say> is narrated like a storyteller, in flowing spoken sentences, while still linking the slide as the format requires.",
      "Depth: judge the tier from the topic as usual.",
    ].join("\n"),
    themes: "cream, paper, pastel",
  },
  decisive: {
    label: "Decisive",
    description: "evaluates ambiguous options, reaches clear reasoned decisions",
    style: [
      "Treat the topic as a decision: frame the question, list the realistic options and the criteria that matter.",
      "Compare the options against the criteria (cards or ul layouts work well), weigh the trade-offs, and then commit to one clear recommendation with the reasoning.",
      "State under which conditions the recommendation would change, and give the first concrete next step.",
      "Each <say> is confident and unambiguous; no hedging beyond the stated conditions.",
      "Depth: judge the tier from the topic as usual.",
    ].join("\n"),
    themes: "contrast-light, midnight",
  },
  casual: {
    label: "Humorous / Casual",
    description: "humor, everyday language, fun analogies",
    style: [
      "Talk like a friendly, funny friend: everyday words, light jokes, playful and surprising analogies from daily life.",
      "Keep the humor kind and harmless; never joke at the expense of people, groups, or sensitive subjects, and keep every fact correct.",
      "Titles can be catchy. Each <say> has a conversational rhythm and at most one joke or fun comparison, so the explanation stays clear.",
      "Depth: judge the tier from the topic as usual.",
    ].join("\n"),
    themes: "pastel, vivid",
  },
  executive: {
    label: "Executive Summary",
    description: "key findings, conclusions, important points like an exec briefing",
    style: [
      "Write like a briefing for a busy executive: the bottom line first, then the key findings, the implications and the recommended action.",
      "No background lectures and no jargon without need. Every slide carries one finding, number or decision point, stated in a short headline-style title.",
      "Prefer ul layouts and compact cards; each <say> is 2 short, crisp sentences that give the point and why it matters.",
      "The final slide lists the conclusions and next steps.",
      "Depth: use the basit tier unless the user explicitly asks for detailed output.",
    ].join("\n"),
    themes: "contrast-light, midnight",
  },
  debate: {
    label: "Debate / Persuasive",
    description: "defends a thesis, addresses counterarguments, builds arguments",
    style: [
      "Defend one clear thesis: state it in the intro, then build the case with the strongest arguments, one per slide, backed by evidence or examples.",
      "Raise the best counterarguments fairly, one slide each, and rebut them directly.",
      "Close with a conclusion slide that restates the thesis and the strongest points. Stay honest: no invented facts or statistics.",
      "Each <say> has a persuasive, confident rhetorical voice.",
      "Depth: judge the tier from the topic as usual.",
    ].join("\n"),
    themes: "contrast-light, forest",
  },
};

export function modeBlock(mode: NarrationMode = DEFAULT_NARRATION_MODE): string {
  const spec = MODE_SPECS[mode];
  return `\n\n## Narration mode: ${mode} (${spec.label})\nThis mode only changes tone, structure and how the <say> lines are written. The STRICT OUTPUT FORMAT, the critical rules and the depth tiers above still apply in full; if the user's request asks for a different length or style explicitly, the user's request wins.\n${spec.style}\nTheme hint (a suggestion only, the topic and mood decide): this mode tends to suit ${spec.themes}.`;
}
