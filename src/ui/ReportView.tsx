import type { Block } from '../reports/document';

/** Renders report blocks as HTML (same blocks the PDF uses). */
export function ReportView({ blocks }: { blocks: Block[] }) {
  return (
    <article className="report" data-testid="report-view">
      {blocks.map((b, i) => {
        switch (b.t) {
          case 'title': return <h2 key={i} className="report-title">{b.text}</h2>;
          case 'subtitle': return <p key={i} className="muted">{b.text}</p>;
          case 'h': return <h3 key={i}>{b.text}</h3>;
          case 'p': return <p key={i} className={b.tone === 'warn' ? 'warn' : b.tone === 'muted' ? 'muted small' : undefined}>{b.text}</p>;
          case 'list': return <ul key={i}>{b.items.map((x, j) => <li key={j}>{x}</li>)}</ul>;
          case 'kv':
            return (
              <table key={i} className="kv"><tbody>
                {b.rows.map(([k, v], j) => <tr key={j}><th scope="row">{k}</th><td>{v}</td></tr>)}
              </tbody></table>
            );
          case 'table':
            return (
              <div key={i} className="table-wrap"><table className="grid">
                <thead><tr>{b.head.map((h, j) => <th key={j} scope="col">{h}</th>)}</tr></thead>
                <tbody>{b.rows.map((r, j) => <tr key={j}>{r.map((c, k) => <td key={k}>{c}</td>)}</tr>)}</tbody>
              </table></div>
            );
          case 'quote':
            return <blockquote key={i}><p>{b.text}</p><footer className="muted small">— {b.by}</footer></blockquote>;
        }
      })}
    </article>
  );
}
