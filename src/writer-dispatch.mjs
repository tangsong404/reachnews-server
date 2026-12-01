/** One successful draft per run by default; revisions must be explicit. */
export function createWriterDispatch(write) {
  let active = null, completed = null, revision = 0;
  return {
    get pending() { return active !== null; },
    async dispatch({ instructions = '', rewrite = false, revisionReason = '' } = {}) {
      if (active) return { outcome: await active, reused: true, revision };
      if (completed && !rewrite) return { outcome: completed, reused: true, revision };
      if (rewrite && (!completed || typeof revisionReason !== 'string' || !revisionReason.trim())) throw new Error('重新写作必须先有成功成稿，并提供明确的 revisionReason；仅想取得正文请直接复用');
      const previousRevision = revision;
      revision += 1;
      // Create the Promise before running user async work, so overlapping dispatches
      // join the same execution instead of producing multiple writer children.
      active = Promise.resolve().then(() => write({ instructions, revisionReason: rewrite ? revisionReason.trim() : '', revision }));
      try { completed = await active; return { outcome: completed, reused: false, revision }; }
      catch (error) { revision = previousRevision; throw error; }
      finally { active = null; }
    },
  };
}
