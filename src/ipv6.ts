// IPv6 literals as host names. No imports: config.ts reads it, and so do the knowledge modules, which load nothing that
// can reach the network.

/** A URL's host name as a connection takes it: an IPv6 literal without its brackets. */
export const unbracketed = (hostname: string): string => hostname.replace(/^\[(.*)\]$/, "$1");

/**
 * An IPv6 literal, bracketed or bare, as the URL parser writes it (its shortest form, without
 * brackets), so two spellings of one address are equal; undefined for anything else, a zone id
 * (`%en0`) included.
 */
export function ipv6Literal(value: string): string | undefined {
  const bare = unbracketed(value);
  if (!bare.includes(":") || !/^[0-9a-f:.]+$/i.test(bare)) return undefined;
  try {
    return unbracketed(new URL(`https://[${bare}]/`).hostname);
  } catch {
    return undefined;
  }
}
