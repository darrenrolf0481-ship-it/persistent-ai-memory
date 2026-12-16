// adapters.mjs • Storage adapters implementing { get(key), cas(key, before, after) }

/**
 * Node.js File System adapter using atomic temp-file renames and an in-process
 * mutex queue. Safe for multi-turn async workflows in a single Node process.
 *
 * @param {string} dir Directory path to store memory snapshots
 * @param {object} fs Node 'node:fs/promises' module
 * @param {object} path Node 'node:path' module
 */
export function nodeFileStore(dir, fs, path) {
  const queues = new Map()
  const safeName = key => encodeURIComponent(key) + ".json"

  const enqueue = (key, task) => {
    const prev = queues.get(key) ?? Promise.resolve()
    const next = prev.then(task, task)
    queues.set(key, next.finally(() => {
      if (queues.get(key) === next) queues.delete(key)
    }))
    return next
  }

  return {
    async get(key) {
      const file = path.join(dir, safeName(key))
      try {
        return await fs.readFile(file, "utf8")
      } catch (err) {
        if (err.code === "ENOENT") return null
        throw err
      }
    },

    cas(key, before, after) {
      return enqueue(key, async () => {
        await fs.mkdir(dir, { recursive: true })
        const file = path.join(dir, safeName(key))
        let current = null
        try {
          current = await fs.readFile(file, "utf8")
        } catch (err) {
          if (err.code !== "ENOENT") throw err
        }

        if (current !== before) return false

        const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`
        await fs.writeFile(tmp, after, "utf8")
        await fs.rename(tmp, file)
        return true
      })
    }
  }
}

/**
 * Browser IndexedDB adapter using native readwrite transactions for true
 * cross-tab atomic Compare-And-Swap (CAS) without external locking APIs.
 *
 * @param {string} dbName IndexedDB database name
 * @param {string} storeName Object store name
 * @param {IDBFactory} idb Defaults to globalThis.indexedDB
 */
export function indexedDbStore(dbName = "agent-memory-db", storeName = "snapshots", idb = globalThis.indexedDB) {
  let dbPromise = null

  function openDb() {
    if (dbPromise) return dbPromise
    dbPromise = new Promise((resolve, reject) => {
      const req = idb.open(dbName, 1)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(storeName)) {
          db.createObjectStore(storeName)
        }
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => {
        dbPromise = null
        reject(req.error)
      }
    })
    return dbPromise
  }

  return {
    async get(key) {
      const db = await openDb()
      return new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, "readonly")
        const req = tx.objectStore(storeName).get(key)
        req.onsuccess = () => resolve(req.result ?? null)
        req.onerror = () => reject(req.error)
      })
    },

    async cas(key, before, after) {
      const db = await openDb()
      return new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, "readwrite")
        const store = tx.objectStore(storeName)
        const getReq = store.get(key)

        let swapped = false
        getReq.onsuccess = () => {
          const current = getReq.result ?? null
          if (current !== before) {
            swapped = false
            return
          }
          store.put(after, key)
          swapped = true
        }

        tx.oncomplete = () => resolve(swapped)
        tx.onerror = () => reject(tx.error)
        tx.onabort = () => reject(tx.error || new Error("IndexedDB transaction aborted"))
      })
    }
  }
}