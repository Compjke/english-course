import { Fragment, type ReactNode } from 'react';

/**
 * Inline markup: **bold** and *italic*, which may be nested
 * (e.g. "*We say **this** here*"). "**" toggles bold, "*" toggles italic.
 */
export function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let bold = false;
  let italic = false;
  let buf = '';
  let k = 0;
  const flush = () => {
    if (!buf) return;
    let node: ReactNode = buf;
    if (bold) node = <strong key={`b${k}`}>{node}</strong>;
    if (italic) node = <em key={`i${k}`}>{node}</em>;
    out.push(typeof node === 'string' ? node : <span key={k}>{node}</span>);
    k++;
    buf = '';
  };
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '*' && text[i + 1] === '*') {
      flush();
      bold = !bold;
      i++;
    } else if (text[i] === '*') {
      flush();
      italic = !italic;
    } else buf += text[i];
  }
  flush();
  return out;
}

export function Rich({ text }: { text: string }) {
  const paras = text.split(/\n\s*\n/);
  return (
    <>
      {paras.map((p, i) => (
        <p key={i}>
          {p.split('\n').map((line, j) => (
            <Fragment key={j}>
              {j > 0 && <br />}
              {inline(line)}
            </Fragment>
          ))}
        </p>
      ))}
    </>
  );
}

export function Inline({ text }: { text: string }) {
  return <>{inline(text)}</>;
}
