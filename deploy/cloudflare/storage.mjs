import { fault, pythonJSON } from "./core.mjs";
export function encoded(body) {
  const text = JSON.stringify(body);
  if (new TextEncoder().encode(text).length > 1800000)
    fault(413, "저장할 기록은 1.8 MB 이하로 준비하세요");
  return text;
}
export class Store {
  constructor(binding) {
    this.db = binding;
  }
  stmt(sql, ...args) {
    return args.length
      ? this.db.prepare(sql).bind(...args)
      : this.db.prepare(sql);
  }
  async rows(sql, ...args) {
    return (await this.stmt(sql, ...args).all()).results;
  }
  async run(sql, ...args) {
    return this.stmt(sql, ...args).run();
  }
  async body(table, id) {
    if (
      ![
        "contexts",
        "generations",
        "material_jobs",
        "product_fact_artifacts",
      ].includes(table)
    )
      throw Error("unknown archive");
    const rows = await this.rows(`SELECT body FROM ${table} WHERE id=?`, id);
    return rows.length ? JSON.parse(rows[0].body) : null;
  }
  async context(context) {
    await this.run(
      "INSERT OR IGNORE INTO contexts(id,body) VALUES (?,?)",
      context.context_id,
      encoded(context),
    );
    const saved = await this.body("contexts", context.context_id);
    if (!sameContext(saved, context))
      fault(409, "같은 Context ID에 서로 다른 자료가 전달됨");
    return saved;
  }
  async saveJob(job, create = false) {
    const previous = job.revision || 0,
      updated = { ...job, revision: previous + 1 };
    const statements = [
      create
        ? this.stmt(
            "INSERT INTO material_jobs(id,product_ref,revision,body) VALUES (?,?,?,?)",
            job.job_id,
            job.product_ref,
            updated.revision,
            encoded(updated),
          )
        : this.stmt(
            "UPDATE material_jobs SET revision=?,body=? WHERE id=? AND revision=?",
            updated.revision,
            encoded(updated),
            job.job_id,
            previous,
          ),
    ];
    if (updated.canonical)
      statements.push(
        this.stmt(
          "INSERT OR IGNORE INTO product_fact_artifacts(id,job_id,body) SELECT ?,?,? WHERE EXISTS (SELECT 1 FROM material_jobs WHERE id=? AND revision=? AND body=?)",
          updated.canonical.artifact_id,
          job.job_id,
          encoded(updated.canonical),
          job.job_id,
          updated.revision,
          encoded(updated),
        ),
      );
    const result = await this.db.batch(statements);
    if (result[0].meta.changes !== 1)
      fault(409, "다른 요청에서 작업이 변경됐습니다. 다시 불러오세요");
    return updated;
  }
}
export function sameContext(a, b) {
  const identity = (c) => {
    const copy = structuredClone(c);
    if (copy.analysis?.product_patterns == null) delete copy.analysis.product_patterns;
    if (copy.analysis?.channel_response == null) delete copy.analysis.channel_response;
    delete copy.created_at;
    return pythonJSON(copy);
  };
  return identity(a) === identity(b);
}
