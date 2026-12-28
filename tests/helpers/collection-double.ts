import { applyUpdate, copyOf, matches } from "./document-double";

/**
 * A small stand-in for a database collection, for tests about what ends up saved. Each name is one
 * collection, shared by the mocked model and the test: `collection("batches").docs`.
 */
type Doc = Record<string, unknown>;

/** What a query returns: awaitable at once, or after select/sort/limit/lean. */
function query<T>(run: () => T) {
  const chain = {
    lean: () => chain,
    limit: () => chain,
    select: () => chain,
    skip: () => chain,
    sort: () => chain,
    then: <A, B>(resolve?: (value: T) => A, reject?: (error: unknown) => B) => Promise.resolve().then(run).then(resolve, reject),
  };
  return chain;
}

class CollectionDouble {
  docs: Doc[] = [];
  /** Runs once, just before the next insert: what someone else does at the same moment. */
  beforeInsert: (() => void) | null = null;
  /** Field combinations that may exist only once. */
  unique: string[][] = [];

  private pick = (filter: Doc = {}) => this.docs.filter((doc) => matches(doc, filter));

  /** A copy that can be changed and saved, like a Mongoose document. */
  private open(doc: Doc | undefined) {
    if (!doc) {
      return null;
    }
    const copy = copyOf(doc);
    const save = async () => {
      this.refuseDuplicate(copy, doc);
      Object.assign(doc, copyOf(copy));
    };
    Object.defineProperty(copy, "save", { value: save });
    return copy;
  }

  private refuseDuplicate(doc: Doc, itself?: Doc) {
    for (const keys of this.unique) {
      if (this.docs.some((existing) => existing !== itself && keys.every((key) => existing[key] === doc[key]))) {
        throw Object.assign(new Error("duplicate key"), { code: 11000 });
      }
    }
  }

  private add(doc: Doc) {
    this.refuseDuplicate(doc);
    this.docs.push(copyOf(doc));
  }

  find = (filter?: Doc) => query(() => this.pick(filter).map((doc) => this.open(doc)!));
  findOne = (filter?: Doc) => query(() => this.open(this.pick(filter)[0]));
  exists = async (filter?: Doc) => (this.pick(filter).length > 0 ? { _id: 1 } : null);
  countDocuments = async (filter?: Doc) => this.pick(filter).length;
  distinct = async (field: string, filter?: Doc) => [...new Set(this.pick(filter).map((doc) => doc[field]))];
  aggregate = async () => [];

  create = async (doc: Doc) => {
    this.add(doc);
    return this.open(this.docs.at(-1));
  };

  insertMany = async (docs: Doc[]) => {
    const { beforeInsert } = this;
    this.beforeInsert = null;
    beforeInsert?.();
    let failure: unknown = null;
    for (const doc of docs) {
      try {
        this.add(doc);
      } catch (error) {
        failure = error;
      }
    }
    if (failure) {
      throw failure;
    }
  };

  private change(docs: Doc[], update: Doc) {
    docs.forEach((doc) => applyUpdate(doc, update));
    return { matchedCount: docs.length, modifiedCount: docs.length };
  }

  updateOne = async (filter: Doc, update: Doc) => this.change(this.pick(filter).slice(0, 1), update);
  updateMany = async (filter: Doc, update: Doc) => this.change(this.pick(filter), update);
  findOneAndUpdate = (filter: Doc, update: Doc) =>
    query(() => {
      const [doc] = this.pick(filter);
      if (doc) {
        applyUpdate(doc, update);
      }
      return this.open(doc);
    });

  private remove(docs: Doc[]) {
    this.docs = this.docs.filter((doc) => !docs.includes(doc));
    return { deletedCount: docs.length };
  }

  deleteOne = async (filter: Doc) => this.remove(this.pick(filter).slice(0, 1));
  deleteMany = async (filter: Doc) => this.remove(this.pick(filter));
}

const collections = new Map<string, CollectionDouble>();

export function collection(name: string) {
  if (!collections.has(name)) {
    collections.set(name, new CollectionDouble());
  }
  return collections.get(name)!;
}

export function emptyCollections() {
  collections.forEach((entry) => {
    entry.docs = [];
    entry.beforeInsert = null;
  });
}
