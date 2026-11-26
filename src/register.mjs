/**
 * 注册流程。
 *
 * 放在独立模块而不是塞进 server.mjs：注册是「校验 + 事务 + 发放凭证」的组合，
 * 每一步都有明确的失败语义，单独成文件才测得动。
 *
 * 关键约束（用户确认）：
 * - 邀请码严格一次性；任何校验失败都**不消耗**邀请码。
 * - 邮箱暂不验证，但必须合法且唯一，可用于登录。
 * - 注册成功直接返回会话凭证，客户端不用再登录一次。
 */
import { createUser, ownedChannelCount, PASSWORD_MIN_LENGTH } from "./domain.mjs";
import { checkInvite, consumeInvite } from "./invites.mjs";
import { DEFAULT_TIER } from "./plans.mjs";
import { verifyCode, consumeVerification } from "./verification.mjs";

/** 只做形状校验，不追求 RFC 5322 完备——真正的有效性由「能否收到信」决定，而本版本不发信。 */
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// 密码下限从 domain 引入，避免与 hashPassword 的校验各写一份。
export { PASSWORD_MIN_LENGTH } from "./domain.mjs";
export const NICKNAME_MAX_LENGTH = 40;

export function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}

/**
 * 逐项校验注册输入。
 *
 * 返回 `{ ok: true, value }` 或 `{ ok: false, code, message }`。
 * 错误码要能被客户端区分（密码不一致 vs 邮箱非法 vs 昵称冲突），
 * 否则用户不知道要改哪里。
 */
export function validateRegistration(db, input = {}) {
  const nickname = String(input.nickname ?? input.name ?? "").trim();
  const email = normalizeEmail(input.email);
  const password = typeof input.password === "string" ? input.password : "";
  const passwordConfirm = typeof input.passwordConfirm === "string"
    ? input.passwordConfirm
    : (typeof input.password_confirm === "string" ? input.password_confirm : "");

  if (!nickname) return { ok: false, code: "nickname_required", message: "昵称不能为空" };
  if (nickname.length > NICKNAME_MAX_LENGTH) {
    return { ok: false, code: "nickname_too_long", message: `昵称最多 ${NICKNAME_MAX_LENGTH} 个字符` };
  }
  if (!email) return { ok: false, code: "email_required", message: "邮箱不能为空" };
  if (!EMAIL_PATTERN.test(email)) return { ok: false, code: "email_invalid", message: "邮箱格式不正确" };
  if (!password) return { ok: false, code: "password_required", message: "密码不能为空" };
  if (password.length < PASSWORD_MIN_LENGTH) {
    return { ok: false, code: "password_too_short", message: `密码至少 ${PASSWORD_MIN_LENGTH} 位` };
  }
  if (!passwordConfirm) return { ok: false, code: "password_confirm_required", message: "请再次输入密码" };
  if (password !== passwordConfirm) return { ok: false, code: "password_mismatch", message: "两次输入的密码不一致" };

  // 唯一性：只和**未删除**的账号比。
  //
  // 已软删除的账号不该继续占着名字——否则用户删号后那个昵称/邮箱永远不能用，
  // 「删除」就名不副实。数据库侧由部分唯一索引兜底（见 db.mjs），
  // 这里的显式检查负责给出可读的错误码与更早的失败。
  // 占用冲突用 409，格式问题用 400：客户端据此决定是「换个名字」还是「改格式」。
  const nameTaken = db.prepare("SELECT id FROM users WHERE name=? AND deleted_at IS NULL").get(nickname);
  if (nameTaken) return { ok: false, status: 409, code: "nickname_taken", message: "该昵称已被使用" };
  const emailTaken = db.prepare("SELECT id FROM users WHERE email=? AND deleted_at IS NULL").get(email);
  if (emailTaken) return { ok: false, status: 409, code: "email_taken", message: "该邮箱已被使用" };

  return { ok: true, value: { nickname, email, password } };
}

/**
 * 执行注册。
 *
 * 顺序刻意设计为「先把所有能失败的事做完，再动数据库」：
 * 校验 → 查邀请码 → 开事务 → 建号 + 核销 → 提交。
 * 任何一步失败都回滚，邀请码回到未使用。
 *
 * `createSession` 由调用方注入（它依赖 server 的会话实现），保持本模块可单测。
 */
export function registerAccount(db, input = {}, { createSession, mailConfigured = false, requireInvite = true } = {}) {
  const validation = validateRegistration(db, input);
  if (!validation.ok) return { ok: false, status: validation.status ?? 400, ...validation };
  const { nickname, email, password } = validation.value;

  // 邮箱验证码：仅当 SMTP 已配置时才要求（未配置时降级，见 brief 的降级表）。
  // 校验失败绝不能消耗邀请码——顺序上放在邀请码核销之前就保证了这点。
  // 先校验、**不消费**：此时邀请码还没查过，若邀请码无效就把验证码烧掉，
  // 用户得重新等 60 秒才能再试——白白浪费一次 SMTP 额度。
  // 消费放到事务内、所有校验都通过之后。
  let verificationRecordId = null;
  if (mailConfigured) {
    const code = String(input.emailCode ?? input.email_code ?? "").trim();
    if (!code) return { ok: false, status: 400, code: "email_code_required", message: "请填写邮箱验证码" };
    const checked = verifyCode(db, { email, purpose: "register", code });
    if (!checked.ok) return { ok: false, status: 400, code: checked.code, message: checked.message };
    verificationRecordId = checked.recordId;
  }

  // 邀请码：由管理页开关决定**是否必需**，而不是是否生效。
  //
  // - 开关开启：必须持有效码，档位由码绑定。
  // - 开关关闭：不要求码；但**仍然校验携带的码**——持码者照样拿到码绑定的档位。
  //   只把「缺码」从错误降级为放行，不把「有码」也一并作废。
  const providedCode = String(input.inviteCode ?? "").trim();
  let invite = null;
  if (requireInvite || providedCode) {
    const inviteCheck = checkInvite(db, providedCode);
    if (!inviteCheck.ok) {
      // 开关关闭时，带了一个无效的码：如实报错，而不是静默按 free 处理——
      // 用户以为自己在用某个码，静默忽略会让他拿到错误档位且毫无提示。
      return { ok: false, status: 400, code: inviteCheck.code, message: inviteCheck.message };
    }
    invite = inviteCheck.invite;
  }
  const tier = invite?.tier || DEFAULT_TIER;

  db.exec("BEGIN IMMEDIATE");
  try {
    // 事务内再核销一次：并发注册同一个码时，这里只有一个能拿到 changes=1。
    if (invite) {
      const consumed = consumeInvite(db, invite.code, null);
      if (!consumed) {
        db.exec("ROLLBACK");
        return { ok: false, status: 400, code: "invite_used", message: "该邀请码已被使用" };
      }
    }

    // 走到这里说明字段、验证码、邀请码都过了；现在才把验证码标记为已用，
    // 与建号在同一事务里，任一步失败都一起回滚。
    if (verificationRecordId) consumeVerification(db, verificationRecordId);

    // createUser 内部完成 bcrypt；不要在这里再算一次，两次哈希只会拖慢注册。
    const created = createUser(db, { name: nickname, email, password, tier });

    // 把核销记录补上真实使用者（consumeInvite 先占位，避免并发窗口）。
    if (invite) db.prepare("UPDATE invites SET used_by=? WHERE code=?").run(created.id, invite.code);

    db.exec("COMMIT");
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch { /* 事务可能已结束 */ }
    // 唯一索引兜底：并发注册撞上同名/同邮箱时，如实报冲突而不是 500。
    const message = String(error?.message || "");
    if (/UNIQUE.*users\.name/i.test(message)) return { ok: false, status: 409, code: "nickname_taken", message: "该昵称已被使用" };
    if (/UNIQUE.*users\.email/i.test(message)) return { ok: false, status: 409, code: "email_taken", message: "该邮箱已被使用" };
    return { ok: false, status: 400, code: "registration_failed", message: `注册失败：${message || "未知错误"}` };
  }

  const account = db.prepare("SELECT id,name,email,tier FROM users WHERE email=?").get(email);
  const session = createSession ? createSession(account.id) : null;
  return { ok: true, account, session, channelCount: ownedChannelCount(db, account.id) };
}
