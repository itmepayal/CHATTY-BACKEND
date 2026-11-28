const TYPO_MAP = {
  teh: "the",
  recieve: "receive",
  seperate: "separate",
  definately: "definitely",
  thier: "their",
  untill: "until",
  alot: "a lot",
  occured: "occurred",
  wierd: "weird",
  im: "I'm",
  dont: "don't",
  cant: "can't",
  wont: "won't",
  didnt: "didn't",
  isnt: "isn't",
  arent: "aren't",
  u: "you",
  ur: "your",
  r: "are",
  plz: "please",
  pls: "please",
  thx: "thank you",
  ty: "thank you",
  idk: "I don't know",
  brb: "be right back",
  asap: "as soon as possible",
};

const HINGLISH_MAP = [
  { reg: /\bkya haal hai\b/gi, rep: "how are you" },
  { reg: /\bkaise ho\b/gi, rep: "how are you" },
  { reg: /\bkaisa hai\b/gi, rep: "how are you" },
  { reg: /\btheek hai\b/gi, rep: "it's all right" },
  { reg: /\bthik hai\b/gi, rep: "all good" },
  { reg: /\bkya kar rahe ho\b/gi, rep: "what are you doing" },
  { reg: /\bkal milte hai\b/gi, rep: "see you tomorrow" },
  { reg: /\bjaldi aao\b/gi, rep: "please come quickly" },
  { reg: /\bshukriya\b/gi, rep: "thank you" },
  { reg: /\bdhanyawad\b/gi, rep: "thank you very much" },
  { reg: /\bkripya\b/gi, rep: "please" },
  { reg: /\bhaan\b/gi, rep: "yes" },
  { reg: /\bnahi\b/gi, rep: "no" },
  { reg: /\bbhai\b/gi, rep: "friend" },
  { reg: /\byaar\b/gi, rep: "buddy" },
  { reg: /\bbahut achha\b/gi, rep: "very good" },
  { reg: /\bchalo\b/gi, rep: "let's go" },
  { reg: /\bkuch nahi\b/gi, rep: "nothing much" },
];

export const runLocalCorrection = (text) => {
  let res = text.trim();
  const changes = [];

  const words = res.split(/\b/);
  const fixedWords = words.map((w) => {
    const lower = w.toLowerCase();
    if (TYPO_MAP[lower]) {
      const fixed = TYPO_MAP[lower];
      changes.push(`Corrected "${w}" to "${fixed}"`);
      return w[0] === w[0].toUpperCase() && w[0] !== w[0].toLowerCase()
        ? fixed.charAt(0).toUpperCase() + fixed.slice(1)
        : fixed;
    }
    if (lower === "i" && w.length === 1) {
      changes.push(`Capitalized "i" to "I"`);
      return "I";
    }
    return w;
  });
  res = fixedWords.join("");
  res = res.replace(/\s+([,?.!;:])/g, "$1");
  res = res.replace(/[ \t]{2,}/g, " ");

  if (res.length > 0 && res[0] !== res[0].toUpperCase()) {
    res = res.charAt(0).toUpperCase() + res.slice(1);
    changes.push("Capitalized first letter of sentence");
  }

  if (res.length > 0 && !/[.!?]$/.test(res)) {
    res = res + ".";
    changes.push("Added ending period");
  }

  return { corrected: res, changes };
};

export const runLocalRewrite = (text, tone) => {
  const { corrected } = runLocalCorrection(text);
  let base = corrected.replace(/[.!?]$/, "");

  switch (tone) {
    case "formal":
    case "professional": {
      base = base
        .replace(/\bwanna\b/gi, "want to")
        .replace(/\bgonna\b/gi, "going to")
        .replace(/\bgotta\b/gi, "need to")
        .replace(/\bdon't\b/gi, "do not")
        .replace(/\bcan't\b/gi, "cannot")
        .replace(/\bwon't\b/gi, "will not");
      return `I would like to kindly note that ${base.charAt(0).toLowerCase() + base.slice(1)}. Please let me know your thoughts.`;
    }
    case "friendly": {
      return `Hey there! Just wanted to share: ${base.charAt(0).toLowerCase() + base.slice(1)}. Have a wonderful day! 😊`;
    }
    case "casual": {
      return `Hey, ${base.charAt(0).toLowerCase() + base.slice(1)}! Catch you later.`;
    }
    case "persuasive": {
      return `I strongly believe that ${base.charAt(0).toLowerCase() + base.slice(1)}. Let's move forward with this!`;
    }
    case "shorter": {
      let short = base
        .replace(/\b(basically|literally|actually|in my opinion|just wanted to say that)\b/gi, "")
        .replace(/\s+/g, " ")
        .trim();
      return short.charAt(0).toUpperCase() + short.slice(1) + ".";
    }
    case "expand": {
      return `To provide some additional context regarding this: ${base.charAt(0).toLowerCase() + base.slice(1)}. Taking these details into account should ensure we are fully aligned.`;
    }
    default:
      return corrected;
  }
};

export const runLocalHinglish = (text) => {
  let res = text;
  for (const { reg, rep } of HINGLISH_MAP) {
    res = res.replace(reg, rep);
  }
  const { corrected } = runLocalCorrection(res);
  return corrected;
};
