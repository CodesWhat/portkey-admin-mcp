import { isValidElement, type ComponentProps, type ReactNode } from "react";

function text(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(text).join("");
  return isValidElement<{ children?: ReactNode }>(node) ? text(node.props.children) : "";
}

function headings(node: ReactNode): string[] {
  if (Array.isArray(node)) return node.flatMap(headings);
  if (!isValidElement<{ children?: ReactNode }>(node)) return [];
  return node.type === "th" ? [text(node.props.children)] : headings(node.props.children);
}

// Call once per page: the number keeps the region names unique.
export function docTable() {
  let count = 0;
  return function DocTable(props: ComponentProps<"table">) {
    count += 1;
    const columns = headings(props.children).filter(Boolean).join(", ");
    return (
      <div
        className="doc-table"
        role="region"
        aria-label={columns ? `Table ${count}: ${columns}` : `Table ${count}`}
        tabIndex={0}
      >
        <table {...props} />
      </div>
    );
  };
}
