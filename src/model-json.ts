// Reading a language model's JSON out of its text, for the questions the add-on asks the owner's
// model (`ether.ai.complete`): the tie-breaker (`matching/tiebreak.ts`) and the learning job
// (`words/`).
//
// Ether validates a reply against the schema it was given and, on any miss, answers
// `invalid_output` with no text at all, so each question keeps its schema loose and, after
// `invalid_output`, asks once more without one and reads the text here.

/**
 * The first JSON object in a model's text that parses: bare, inside a code fence, or after a
 * sentence; a brace inside a string is part of the string. Null when there is none.
 */
export function firstJsonObject(text: string): unknown {
  for (let start = text.indexOf("{"); start >= 0; start = text.indexOf("{", start + 1)) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i++) {
      const c = text[i];
      if (escaped) escaped = false;
      else if (inString) {
        if (c === "\\") escaped = true;
        else if (c === '"') inString = false;
      } else if (c === '"') inString = true;
      else if (c === "{") depth++;
      else if (c === "}" && --depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1));
        } catch {
          break;
        }
      }
    }
  }
  return null;
}
