import type { HTMLAttributes } from "react";
import { cn } from "../cn";

/** `title`: the row's full label when the card shows a shorter one (the cell's tooltip). */
export interface DiffRow { label: string; before: string; after: string; title?: string }

/**
 * Before and after table for proposals, light (UI revamp feature 5): small muted column heads, hairlines between rows
 * and no box; the before value is muted and the after value carries the weight. Values render as text (React escapes
 * them); nothing is truncated.
 */
export function DiffTable({ rows, className, ...props }: { rows: DiffRow[] } & HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn("overflow-x-auto", className)} {...props}>
      <table className="w-full border-collapse text-[13px]">
        <thead>
          <tr className="text-left text-0 text-gray-10">
            <th className="py-1 pr-3 font-normal">Field</th>
            <th className="py-1 pr-3 font-normal">Before</th>
            <th className="py-1 font-normal">After</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => {
            const changed = r.before !== r.after;
            return (
              <tr key={`${r.label}-${i}`} className="border-t border-gray-a3 align-top">
                <td className="py-1.5 pr-3 text-gray-11" title={r.title}>{r.label}</td>
                <td className={cn("tabular py-1.5 pr-3 break-words whitespace-pre-wrap", changed && "text-gray-10")}>{r.before}</td>
                <td className={cn("tabular py-1.5 break-words whitespace-pre-wrap", changed && "font-medium text-foreground")}>{r.after}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
