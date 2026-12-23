// Writes the type declarations of the published engine bundle (#822): TypeScript reads them from the
// JavaScript source and its JSDoc, so there is no second description of the API to keep in step.
//
//   dist/client.js      the built module (engine-bundle.mjs)
//   dist/client.d.ts    beside it, where TypeScript looks for it: re-exports the declarations below
//   dist/types/**       the declarations those re-exports reach, laid out as the repository is
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const ts = createRequire(import.meta.url)("typescript");
const { factory } = ts;

/** The source tree each declaration keeps its place in. */
const SOURCE_ROOT = path.join(root, "packages");

const anyType = () => factory.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword);
const isNull = (type) => ts.isLiteralTypeNode(type) && type.literal.kind === ts.SyntaxKind.NullKeyword;
const isNothing = (type) => isNull(type) || type.kind === ts.SyntaxKind.UndefinedKeyword;

/**
 * What TypeScript reads off a JavaScript value that says too little: a default of `null`, `[]` or `{}`
 * is typed as only ever that, and a JSDoc `object` as something with no readable properties. Each would
 * refuse valid code, so each is `any`. A union that also names something real (`string | null`) is kept,
 * and so is a lone `undefined`: it marks a property one member of a union does not have.
 */
function saysTooLittle(type) {
  if (ts.isUnionTypeNode(type)) return type.types.every(isNothing);
  return isNull(type) || type.kind === ts.SyntaxKind.ObjectKeyword || (ts.isTypeLiteralNode(type) && type.members.length === 0);
}

/** The `null` properties of a union's members that another member gives a real type: there `null` is an answer. */
function answeredNulls(union) {
  const properties = union.types.filter(ts.isTypeLiteralNode).flatMap((literal) => literal.members.filter((member) => ts.isPropertySignature(member) && member.type));
  const real = new Set(properties.filter(({ type }) => !isNothing(type) && !saysTooLittle(type)).map((property) => property.name.text));
  return properties.filter(({ name, type }) => isNull(type) && real.has(name.text)).map(({ type }) => type);
}

/**
 * The members a destructured parameter's type lacks. An option with neither a JSDoc line nor a default
 * is not in the type TypeScript infers, so a caller passing it would be told it does not exist: it is
 * declared as an optional `any`. `...options` takes any name.
 */
function undeclaredOptions(pattern, members) {
  const declared = new Set(members.map((member) => member.name?.text));
  const named = pattern.elements.filter((element) => !element.dotDotDotToken).map((element) => (element.propertyName ?? element.name).text);
  const added = named.filter((name) => name && !declared.has(name)).map((name) => factory.createPropertySignature(undefined,
    ts.isIdentifierText(name, ts.ScriptTarget.ES2022) ? name : factory.createStringLiteral(name),
    factory.createToken(ts.SyntaxKind.QuestionToken), anyType()));
  if (named.length < pattern.elements.length) {
    const key = factory.createParameterDeclaration(undefined, undefined, "option", undefined, factory.createKeywordTypeNode(ts.SyntaxKind.StringKeyword));
    added.push(factory.createIndexSignature(undefined, [key], anyType()));
  }
  return added;
}

/** Makes the declarations read from JavaScript accept what the code accepts. TypeScript sources say what they mean. */
function acceptWhatTheCodeAccepts(context) {
  const kept = new Set();
  const visit = (node) => {
    if (kept.has(node)) return node;
    if (ts.isUnionTypeNode(node) && !saysTooLittle(node)) {
      node.types.filter(isNothing).concat(answeredNulls(node)).forEach((type) => kept.add(type));
    } else if (ts.isTypeNode(node) && saysTooLittle(node)) {
      return anyType();
    } else if (ts.isArrayTypeNode(node) && node.elementType.kind === ts.SyntaxKind.NeverKeyword) {
      return factory.createArrayTypeNode(anyType());
    } else if (ts.isParameter(node) && ts.isObjectBindingPattern(node.name) && node.type && ts.isTypeLiteralNode(node.type)) {
      // Before its members are judged: a pattern with no typed option at all reads as `{}`.
      const members = [...node.type.members, ...undeclaredOptions(node.name, node.type.members)];
      return ts.visitEachChild(factory.updateParameterDeclaration(node, node.modifiers, node.dotDotDotToken, node.name,
        node.questionToken, factory.createTypeLiteralNode(members), node.initializer), visit, context);
    }
    return ts.visitEachChild(node, visit, context);
  };
  return (file) => (/\.m?js$/.test(file.fileName) ? ts.visitEachChild(file, visit, context) : file);
}

/** `x.js`, `x.ts` -> `x.d.ts`; `x.mjs`, `x.mts` -> `x.d.mts`. */
const declarationPath = (file) => file.replace(/\.(m?)[jt]s$/, ".d.$1ts");

/** A declaration's relative imports, as the files they name. */
const importsOf = (file, text) => [...text.matchAll(/(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)(["'])(\.[^"']+)\1/g)]
  .map((match) => path.join(path.dirname(file), match[2]));

/**
 * @param {object} args
 * @param {string} args.outDir                    the built bundle's directory
 * @param {Record<string, string>} args.modules   entry name in `outDir`, without extension -> repo path of its source
 * @returns {{ files: number }}
 */
export function buildEngineTypes({ outDir, modules }) {
  const typesDir = path.join(outDir, "types");
  const sources = Object.values(modules).map((module) => path.join(root, module));
  const program = ts.createProgram(sources, {
    allowJs: true, checkJs: false, declaration: true, emitDeclarationOnly: true, allowImportingTsExtensions: true,
    module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, target: ts.ScriptTarget.ES2022,
    strict: true, skipLibCheck: true, resolveJsonModule: true, esModuleInterop: true,
    types: ["node"], typeRoots: [path.join(root, "node_modules/@types")], rootDir: SOURCE_ROOT, outDir: typesDir,
  });
  const emitted = new Map();
  const { diagnostics } = program.emit(undefined, (file, text) => emitted.set(path.relative(typesDir, file), text),
    undefined, undefined, { afterDeclarations: [acceptWhatTheCodeAccepts] });
  if (diagnostics.length > 0) {
    throw new Error(`The engine's types could not be emitted:\n${ts.formatDiagnostics(diagnostics, { getCanonicalFileName: (name) => name, getCurrentDirectory: () => root, getNewLine: () => "\n" })}`);
  }

  // Only what an entry reaches: the program also holds modules that no public type mentions.
  const reached = new Set(Object.values(modules).map((module) => declarationPath(path.relative("packages", module))));
  for (const file of reached) {
    if (!emitted.has(file)) throw new Error(`No declaration was emitted for ${file}, which a public type needs.`);
    for (const imported of importsOf(file, emitted.get(file))) reached.add(declarationPath(imported));
  }
  const write = (file, text) => {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  for (const file of reached) {
    // The source names its TypeScript modules `.ts`; what a consumer resolves is a built module's name.
    write(path.join(typesDir, file), emitted.get(file).replace(/(["'])(\.[^"']+)\.(m?)ts\1/g, "$1$2.$3js$1"));
  }
  for (const [entry, module] of Object.entries(modules)) {
    const target = path.posix.relative(path.posix.dirname(entry), path.posix.join("types", path.relative("packages", module)));
    write(path.join(outDir, `${entry}.d.ts`), `export * from "${target.startsWith(".") ? target : `./${target}`}";\n`);
  }
  return { files: reached.size + Object.keys(modules).length };
}
