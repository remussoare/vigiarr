/** A catalog of an area: flat dot-separated keys → text. Plurals use suffixes `_zero|_one|_two|_few|_many|_other`. */
export type Messages = Record<string, string>;
/** Another language's catalog must have exactly the English keys (the compiler checks it). */
export type Catalog<T> = { [K in keyof T]: string };
