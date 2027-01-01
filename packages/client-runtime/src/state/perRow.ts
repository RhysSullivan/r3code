/**
 * `read` once for each row object. The lists run over every row at each change, and an update
 * replaces the rows it changes and keeps the others, so only those are read again. `read` may
 * depend on nothing but the row: no clock, and nothing of other rows.
 */
export function perRow<Row extends object, Value extends {} | null>(
  read: (row: Row) => Value,
): (row: Row) => Value {
  const values = new WeakMap<Row, Value>();
  return (row) => {
    let value = values.get(row);
    if (value === undefined) {
      value = read(row);
      values.set(row, value);
    }
    return value;
  };
}
