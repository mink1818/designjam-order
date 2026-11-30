import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const ROOT_ADMIN_EMAILS = new Set([
  "900smk@naver.com",
  "sm0727sm@hanmail.net",
  "p1028p@naver.com",
]);

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" },
  });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "POST 요청만 허용됩니다." }, 405);

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const authHeader = req.headers.get("Authorization") || "";
    if (!authHeader.startsWith("Bearer ")) return json({ error: "로그인이 필요합니다." }, 401);

    const callerClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: callerData, error: callerError } = await callerClient.auth.getUser();
    const caller = callerData.user;
    if (callerError || !caller) return json({ error: "로그인 정보를 확인할 수 없습니다." }, 401);

    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: callerProfile } = await admin
      .from("customers")
      .select("id,is_admin,blocked,email,admin_role")
      .eq("id", caller.id)
      .maybeSingle();
    const callerEmail = String(caller.email || callerProfile?.email || "").toLowerCase();
    const isDeveloper = ROOT_ADMIN_EMAILS.has(callerEmail) || callerProfile?.admin_role === "developer_admin";
    const allowed = isDeveloper || (callerProfile?.is_admin === true && callerProfile?.blocked !== true);
    if (!allowed) return json({ error: "관리자 권한이 없습니다." }, 403);

    const body = await req.json().catch(() => ({}));
    const action = String(body.action || "");
    const protectedActions = new Set(["create_admin", "update_admin_profile", "set_admin_role", "set_admin_blocked"]);
    if (protectedActions.has(action)) {
      if (!isDeveloper) return json({ error: "이 작업은 개발관리자만 가능합니다." }, 403);
      const { data: grant } = await admin.from("admin_security_grants").select("password_verified_until,email_verified_until").eq("user_id", caller.id).maybeSingle();
      const now = Date.now();
      if (!grant?.password_verified_until || new Date(grant.password_verified_until).getTime() < now || !grant?.email_verified_until || new Date(grant.email_verified_until).getTime() < now) {
        return json({ error: "현재 비밀번호와 메일 인증을 먼저 완료하세요." }, 403);
      }
    }

    if (action === "change_customer_login_phone") {
      if (callerProfile?.blocked === true || !(isDeveloper || (callerProfile?.is_admin === true && callerProfile.admin_role === "admin"))) {
        return json({ error: "관리자 또는 개발관리자만 로그인 번호를 변경할 수 있습니다." }, 403);
      }
      const id = String(body.target_id || "");
      const phone = String(body.phone || "").replace(/[\s-]/g, "");
      if (!/^01\d{8,9}$/.test(phone) || !id || id === caller.id) return json({ error: "대상 거래처와 새 휴대폰 번호를 확인하세요." }, 400);
      const { data: target, error: profileError } = await admin.from("customers").select("id,is_admin,admin_role,email").eq("id", id).maybeSingle();
      if (profileError || !target || target.is_admin !== false) return json({ error: "일반 거래처 계정만 변경할 수 있습니다." }, 400);
      const { data: auth, error: authError } = await admin.auth.admin.getUserById(id);
      const oldEmail = auth?.user?.email || "";
      if (authError || !/^01\d{8,9}@phone\.designsocks\.kr$/.test(oldEmail)) return json({ error: "휴대폰 번호로 가입한 거래처만 변경할 수 있습니다." }, 400);
      const email = `${phone}@phone.designsocks.kr`;
      const { data: duplicate, error: duplicateError } = await admin.from("customers").select("id").eq("email", email).neq("id", id).limit(1);
      if (duplicateError) return json({ error: "번호 중복 확인에 실패했습니다." }, 500);
      if (duplicate?.length) return json({ error: "이미 등록된 로그인 번호입니다." }, 409);
      if (email !== oldEmail) {
        const result = await admin.auth.admin.updateUserById(id, { email });
        if (result.error) return json({ error: result.error.code === "email_exists" ? "이미 등록된 로그인 번호입니다." : "인증 계정 번호 변경에 실패했습니다." }, 400);
      }
      const { data: saved, error: saveError } = await admin.from("customers").update({ email, phone }).eq("id", id).eq("is_admin", false).select("id").maybeSingle();
      if (saveError || !saved) {
        const current = await admin.auth.admin.getUserById(id);
        const rollback = email !== oldEmail && current.data?.user?.email === email
          ? await admin.auth.admin.updateUserById(id, { email: oldEmail }) : null;
        return json({ error: rollback && !rollback.error ? "거래처 정보 저장 실패로 로그인 번호를 원래대로 돌렸습니다." : "거래처 정보 동기화에 실패했습니다. 로그인 번호와 연락처를 확인하세요." }, 500);
      }
      return json({ ok: true });
    }

    if (action === "set_password") {
      const targetId = String(body.target_id || "");
      const password = String(body.password || "");
      if (!targetId) return json({ error: "대상 계정이 없습니다." }, 400);
      if (password.length < 6) return json({ error: "비밀번호는 6자리 이상이어야 합니다." }, 400);

      // 거래처 비밀번호는 일반 관리자와 개발관리자 모두 변경할 수 있다.
      // 관리자 계정 자체의 비밀번호 변경은 기존 보안 정책대로 개발관리자 + 추가 인증이 필요하다.
      const { data: targetProfile, error: targetProfileError } = await admin
        .from("customers")
        .select("id,is_admin")
        .eq("id", targetId)
        .maybeSingle();
      if (targetProfileError) return json({ error: `대상 계정 확인 실패: ${targetProfileError.message}` }, 400);
      if (!targetProfile) return json({ error: "대상 계정을 찾을 수 없습니다." }, 404);

      if (targetProfile.is_admin === true) {
        if (!isDeveloper) return json({ error: "관리자 계정 비밀번호는 개발관리자만 변경할 수 있습니다." }, 403);
        const { data: grant } = await admin.from("admin_security_grants")
          .select("password_verified_until,email_verified_until")
          .eq("user_id", caller.id)
          .maybeSingle();
        const now = Date.now();
        if (!grant?.password_verified_until || new Date(grant.password_verified_until).getTime() < now || !grant?.email_verified_until || new Date(grant.email_verified_until).getTime() < now) {
          return json({ error: "현재 비밀번호와 메일 인증을 먼저 완료하세요." }, 403);
        }
      }

      const { error } = await admin.auth.admin.updateUserById(targetId, { password });
      if (error) return json({ error: error.message }, 400);
      return json({ ok: true, message: "비밀번호가 변경되었습니다." });
    }

    if (action === "update_admin_profile") {
      const targetId = String(body.target_id || "");
      const name = String(body.name || "").trim();
      const email = String(body.email || "").trim().toLowerCase();
      if (!targetId) return json({ error: "대상 관리자 계정이 없습니다." }, 400);
      if (!name) return json({ error: "관리자 이름을 입력하세요." }, 400);
      if (!/^\S+@\S+\.\S+$/.test(email)) return json({ error: "관리자 이메일을 정확히 입력하세요." }, 400);

      const { data: targetProfile } = await admin.from("customers")
        .select("id,email,business_name,owner_name,is_admin")
        .eq("id", targetId)
        .maybeSingle();
      if (!targetProfile?.is_admin) return json({ error: "관리자 계정을 찾을 수 없습니다." }, 404);

      const { data: authTarget, error: authReadError } = await admin.auth.admin.getUserById(targetId);
      if (authReadError || !authTarget.user) return json({ error: authReadError?.message || "로그인 계정을 찾을 수 없습니다." }, 400);
      const previousEmail = String(authTarget.user.email || targetProfile.email || "");
      const previousMetadata = authTarget.user.user_metadata || {};
      const { error: authUpdateError } = await admin.auth.admin.updateUserById(targetId, {
        email,
        email_confirm: true,
        user_metadata: { ...previousMetadata, business_name: name, owner_name: name, email },
      });
      if (authUpdateError) return json({ error: `로그인 정보 수정 실패: ${authUpdateError.message}` }, 400);

      const { error: profileError } = await admin.from("customers").update({
        email,
        business_name: name,
        owner_name: name,
      }).eq("id", targetId).eq("is_admin", true);
      if (profileError) {
        await admin.auth.admin.updateUserById(targetId, {
          email: previousEmail,
          email_confirm: true,
          user_metadata: previousMetadata,
        });
        return json({ error: `관리자 정보 저장 실패: ${profileError.message}` }, 400);
      }
      return json({ ok: true, admin: { id: targetId, email, name }, relogin_required: targetId === caller.id && email !== previousEmail.toLowerCase() });
    }

    if (action === "create_admin") {
      const email = String(body.email || "").trim().toLowerCase();
      const password = String(body.password || "");
      const name = String(body.name || "").trim();
      const role = ["developer_admin", "admin", "manager"].includes(String(body.role)) ? String(body.role) : "admin";
      if (!isDeveloper) return json({ error: "개발관리자만 관리자 계정을 추가할 수 있습니다." }, 403);
      if (!/^\S+@\S+\.\S+$/.test(email)) return json({ error: "관리자 이메일을 정확히 입력하세요." }, 400);
      if (password.length < 8) return json({ error: "관리자 비밀번호는 8자리 이상이어야 합니다." }, 400);
      if (!name) return json({ error: "관리자 이름을 입력하세요." }, 400);

      const { data, error } = await admin.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: { business_name: name, owner_name: name, email, is_admin: true },
      });
      if (error || !data.user) return json({ error: error?.message || "관리자 계정을 만들지 못했습니다." }, 400);

      const profile = {
        id: data.user.id,
        email,
        business_name: name,
        owner_name: name,
        is_admin: true,
        approved: true,
        blocked: false,
        admin_role: role,
      };
      const { error: profileError } = await admin.from("customers").upsert(profile, { onConflict: "id" });
      if (profileError) {
        await admin.auth.admin.deleteUser(data.user.id);
        return json({ error: `관리자 정보 저장 실패: ${profileError.message}` }, 400);
      }
      return json({ ok: true, admin: { id: data.user.id, email, name } });
    }

    if (action === "set_admin_role") {
      if (!isDeveloper) return json({ error: "개발관리자만 권한을 변경할 수 있습니다." }, 403);
      const targetId = String(body.target_id || "");
      const role = ["developer_admin", "admin", "manager"].includes(String(body.role)) ? String(body.role) : "admin";
      if (!targetId) return json({ error: "대상 관리자가 없습니다." }, 400);
      if (targetId === caller.id && role !== "developer_admin") return json({ error: "현재 로그인한 개발관리자 본인의 권한은 낮출 수 없습니다." }, 400);
      if (role !== "developer_admin") {
        const { count } = await admin.from("customers").select("id", { count: "exact", head: true }).eq("is_admin", true).eq("admin_role", "developer_admin").eq("blocked", false);
        const { data: target } = await admin.from("customers").select("admin_role").eq("id", targetId).maybeSingle();
        if (target?.admin_role === "developer_admin" && (count || 0) <= 1) return json({ error: "마지막 개발관리자는 일반 관리자로 변경할 수 없습니다." }, 400);
      }
      const { error } = await admin.from("customers").update({ admin_role: role }).eq("id", targetId).eq("is_admin", true);
      if (error) return json({ error: error.message }, 400);
      return json({ ok: true });
    }

    if (action === "set_admin_blocked") {
      const targetId = String(body.target_id || "");
      const blocked = Boolean(body.blocked);
      if (!targetId) return json({ error: "대상 관리자가 없습니다." }, 400);
      if (!isDeveloper) return json({ error: "개발관리자만 계정 상태를 변경할 수 있습니다." }, 403);
      if (targetId === caller.id) return json({ error: "현재 로그인한 본인 계정은 사용 중지할 수 없습니다." }, 400);
      const { error } = await admin.from("customers").update({ blocked }).eq("id", targetId).eq("is_admin", true);
      if (error) return json({ error: error.message }, 400);
      return json({ ok: true });
    }

    return json({ error: "지원하지 않는 작업입니다." }, 400);
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : "처리 중 오류가 발생했습니다." }, 500);
  }
});
