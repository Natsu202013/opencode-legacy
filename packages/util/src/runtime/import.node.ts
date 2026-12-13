import { Script, constants } from "node:vm"
import { createRequire, isBuiltin, registerHooks } from "node:module"
import { statSync } from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

export async function importModule(specifier: string) {
  const imported = (await new Script(`import(${JSON.stringify(specifier)})`, {
    importModuleDynamically: constants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
  }).runInThisContext()) as unknown
  if (typeof imported !== "object" || imported === null) return imported

  const module = imported as Record<string, unknown>
  const exports = module["module.exports"]
  if (exports !== module.default || (typeof exports !== "object" && typeof exports !== "function") || exports === null)
    return imported
  return Object.assign({}, module, exports)
}

export function resolveModule(specifier: string, directory: string) {
  // Node only accepts import.meta.resolve's parent URL behind an experimental
  // flag. Scope this synchronous resolution to the caller's package directory
  // through the supported resolver hook instead.
  const parentURL = pathToFileURL(path.join(directory, "package.json")).href
  const meta = import.meta as ImportMeta & { resolve?: unknown }
  const nativeResolve = typeof meta.resolve === "function" ? (meta.resolve as (specifier: string) => string) : undefined
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (nativeResolve) return nextResolve(specifier, { ...context, parentURL })
      // Single executable applications have no import.meta.resolve, so resolve
      // through require instead while still honoring the import conditions.
      return nextResolve(specifier, {
        ...context,
        parentURL,
        conditions: [...context.conditions, "import", "default"],
      })
    },
  })
  try {
    const resolve = (target: string) => {
      const resolved = nativeResolve
        ? nativeResolve(path.isAbsolute(target) ? pathToFileURL(target).href : target)
        : resolveWithoutImportMeta(target, parentURL)
      if (resolved.startsWith("file:")) statSync(new URL(resolved))
      return resolved
    }
    try {
      return resolve(specifier)
    } catch (error) {
      if (path.extname(specifier) || !missing(error)) throw error
      // Node does not infer extensions for local files or legacy package
      // subpaths. Resolve each candidate natively so package exports still apply.
      for (const extension of [".ts", ".tsx", ".js", ".jsx", ".mts", ".mjs", ".cts", ".cjs"]) {
        try {
          return resolve(specifier + extension)
        } catch (cause) {
          if (!missing(cause)) throw cause
        }
      }
      throw error
    }
  } finally {
    hook.deregister()
  }
}

function resolveWithoutImportMeta(target: string, parentURL: string) {
  const specifier = target.startsWith("file:") ? fileURLToPath(target) : target
  const resolved = createRequire(parentURL).resolve(specifier)
  return isBuiltin(resolved) ? resolved : pathToFileURL(resolved).href
}

function missing(error: unknown) {
  return (
    error instanceof Error &&
    "code" in error &&
    ["ENOENT", "ENOTDIR", "MODULE_NOT_FOUND", "ERR_MODULE_NOT_FOUND"].includes(String(error.code))
  )
}
