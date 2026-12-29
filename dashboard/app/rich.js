import { Fragment } from "react";
import { fill, template } from "../lib/i18n.js";

// t() for text with tags in it. <b> is bold; others are given in `tags`, as { a: (text) => <a …>{text}</a> }.
// Values are filled in after the tags are found, so nothing in a value is ever taken for a tag.
export function rich(en, vars, tags = {}) {
  const all = { b: (s) => <b>{s}</b>, ...tags };
  return template(en).split(/(<\w+>.*?<\/\w+>)/).map((part, i) => {
    const [, tag, inside] = part.match(/^<(\w+)>(.*)<\/\1>$/) || [];
    return <Fragment key={i}>{all[tag] ? all[tag](fill(inside, vars)) : fill(part, vars)}</Fragment>;
  });
}
