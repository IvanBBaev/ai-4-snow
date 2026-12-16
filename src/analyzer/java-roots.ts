// The ways a script reaches Java (FIX-159, folding FIX-NEW-java-top-packages): one set, which the
// code's lists of them read and to which a test pins the data files. Pure: no I/O.
//
// Rhino's top-level Java packages, `Packages` and its shortcuts `java`, `javax`, `org`, `com`, `edu`
// and `net`, each a prefix (any member under one is a Java package or class), and its functions that
// reach Java: `getClass`, `JavaImporter`, `JavaAdapter`, `importClass` and `importPackage`. Each is
// EXEC-JAVA (the catalogue, src/analyzer/data/glide-api.json), a known server global
// (server-globals.json's `rhino` and `rhino-java` groups), a namespace root of the class-word rule
// (rules/never.ts), code the analyzer does not read (rules/query-script.ts, params-trust.ts and the
// text scan's) or see (EXEC-UNMODELED's readers, FIX-152: rules/unmodeled.ts, scan-unmodeled.ts) and a
// global a story frame refuses (rules/frame.ts);
// test/analyzer/java-roots.test.js pins that the data files name the same set. `org`, `com`, `edu`,
// `net`, `getClass`, `JavaAdapter`, `importClass` and `importPackage` are standard Rhino, not
// observed in Scripts - Background yet (`verified: false`, Q-026). A member's `getClass` hands out
// a Java object's class, and with it Java reflection: it is EXEC-JAVA too (rules/dangerous.ts, the
// text scan).

/** Rhino's top-level Java packages: each a prefix, any member under it is Java. */
export const JAVA_PACKAGES: readonly string[] = ["Packages", "java", "javax", "org", "com", "edu", "net"];

/** Rhino's top-level functions that reach Java. */
export const JAVA_FUNCTIONS: readonly string[] = ["getClass", "JavaImporter", "JavaAdapter", "importClass", "importPackage"];

/** Every global name by which a script reaches Java. */
export const JAVA_ROOTS: ReadonlySet<string> = new Set([...JAVA_PACKAGES, ...JAVA_FUNCTIONS]);

/** The member by which a Java object hands out its class: Java reflection, on any receiver. */
export const JAVA_CLASS_MEMBER = "getClass";
