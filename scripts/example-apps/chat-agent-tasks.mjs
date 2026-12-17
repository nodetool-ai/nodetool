// Steps whose whole job is one language-model agent writing text. In chat the
// app agent writes that text itself, so no second agent runs inside a card:
// each operation becomes an agent task, its displayed outputs become
// variables the agent writes, and the card shows them in the conversation.
// The page still runs the workflow and fills the same variables.

const OFFER_COPY = [
  "Write three copy routes for `offer` yourself: Plain, Playful and Premium, each a headline and one supporting line. Keep product facts exactly as the offer states them and invent no claims.",
  "Write them as Markdown with a bold label per route."
];

const TASKS = {
  "ad-maker": {
    copy: OFFER_COPY,
    headlines: [
      "Write five landing-page headline angles for `offer` yourself, each a different promise (benefit, moment, contrast, identity, urgency), at most eight words each.",
      "Write them as a numbered Markdown list."
    ]
  },
  "ugc-product-video": {
    copy: [...OFFER_COPY, "A creator will say these to camera, so keep each line speakable in one breath."]
  },
  "viral-ad-engine": {
    copy: [...OFFER_COPY, "They open a short vertical ad, so lead each with the hook."]
  },
  "sku-factory": {
    listing: [
      "Write the marketplace listing for the product in `packshot` yourself. Look at the image first.",
      "Write a title under 80 characters, five benefit bullets, and a two-sentence description as Markdown. Describe only what the photo shows and say nothing about materials or sizes it does not show."
    ]
  },
  "dubbing-desk": {
    translate: [
      "Translate `script` into the target language yourself (the Target language value on the translate step).",
      "Keep each line about as long as the source line when spoken, so the dub fits the picture. Keep names and brand terms as they are. Write the plain translated script, one line per source line."
    ],
    subtitles: [
      "Split `translation` into subtitle lines yourself: at most 42 characters per line and two lines per subtitle, broken at natural pauses.",
      "Write them as a numbered Markdown list, one subtitle per item."
    ]
  }
};

const TYPE_OF = { Markdown: "str", Text: "str", Image: "image", Video: "video", Audio: "audio" };

const camel = (...parts) =>
  parts
    .map((part, index) => {
      const words = String(part).split(/[^A-Za-z0-9]+/).filter(Boolean);
      return words
        .map((word, wordIndex) =>
          index === 0 && wordIndex === 0
            ? word.toLowerCase()
            : word[0].toUpperCase() + word.slice(1).toLowerCase()
        )
        .join("");
    })
    .join("");

const taskText = (lines, writes) =>
  [
    ...lines,
    `Read the values with ui_app_run_get_state first. Write ${writes} with ui_app_run_set_inputs, then show the step so the result appears in the chat.`
  ].join("\n");

/** One app spec with its text steps turned into agent tasks. */
const withTasks = (app) => {
  const tasks = TASKS[app.slug];
  if (!tasks) return app;
  const variables = [...(app.variables ?? [])];
  const sections = app.sections.map((section) => ({
    ...section,
    results: (section.results ?? []).map((result) => {
      if (!result.show || !tasks[result.op]) return result;
      const own = camel(result.show);
      const variableId = variables.some((variable) => variable.id === own) ? camel(result.op, result.show) : own;
      if (!variables.some((variable) => variable.id === variableId)) {
        variables.push({ id: variableId, name: result.label, scope: "instance", type: TYPE_OF[result.as] ?? "str" });
      }
      const { show, op, ...rest } = result;
      return { ...rest, showVar: variableId, mapsFrom: { op, show } };
    })
  }));
  const mapped = sections.flatMap((section) => section.results.filter((result) => result.mapsFrom));
  const operations = app.operations.map((operation) => {
    const lines = tasks[operation.id];
    if (!lines) return operation;
    const outputs = { ...(operation.outputs ?? {}) };
    for (const result of mapped) {
      if (result.mapsFrom.op === operation.id) {
        outputs[result.mapsFrom.show] = { to: "variable", variableId: result.showVar };
      }
    }
    const writes = Object.values(outputs).map((mapping) => `\`${mapping.variableId}\``).join(" and ");
    return { ...operation, outputs, agentTask: taskText(lines, writes) };
  });
  for (const id of Object.keys(tasks)) {
    if (!operations.some((operation) => operation.id === id)) {
      throw new Error(`${app.name}: agent task names unknown operation "${id}"`);
    }
  }
  return {
    ...app,
    variables,
    operations,
    sections: sections.map((section) => ({
      ...section,
      results: section.results.map(({ mapsFrom, ...result }) => result)
    }))
  };
};

export const withChatAgentTasks = (apps) => {
  const slugs = new Set(apps.map((app) => app.slug));
  for (const slug of Object.keys(TASKS)) {
    if (!slugs.has(slug)) throw new Error(`agent tasks name unknown app "${slug}"`);
  }
  return apps.map(withTasks);
};
