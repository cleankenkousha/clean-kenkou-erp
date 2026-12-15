// @ts-nocheck
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-webhook-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const jsonResponse = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

const sha256Hex = async (text: string): Promise<string> => {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
};

const timingSafeEqual = (a: string, b: string): boolean => {
  const aBytes = new TextEncoder().encode(a);
  const bBytes = new TextEncoder().encode(b);
  if (aBytes.length !== bBytes.length) return false;
  let diff = 0;
  for (let i = 0; i < aBytes.length; i++) {
    diff |= aBytes[i] ^ bBytes[i];
  }
  return diff === 0;
};

const normalizeKey = (key: string): string =>
  key.trim().replace(/：/g, ":").replace(/　/g, " ").replace(/\s+/g, " ");

const pickField = (record: Record<string, unknown>, candidates: string[]): string => {
  for (const candidate of candidates) {
    if (record[candidate] !== undefined && record[candidate] !== null) {
      const val = String(record[candidate]).trim();
      if (val) return val;
    }
  }
  const normalizedTargets = new Set(candidates.map(normalizeKey));
  for (const [k, v] of Object.entries(record)) {
    if (normalizedTargets.has(normalizeKey(k)) && v !== undefined && v !== null) {
      const val = String(v).trim();
      if (val) return val;
    }
  }
  return "";
};

const normalizePhoneDigits = (phone: string): string =>
  phone.replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0)).replace(/\D/g, "");

const parseReceivedAtIso = (timestampRaw: string): string => {
  if (!timestampRaw) return new Date().toISOString();
  // Googleフォームの "YYYY/MM/DD HH:mm:ss" を JST (+09:00) として解釈
  const normalized = timestampRaw.trim().replace(/\//g, "-");
  const jstMatch = normalized.match(/^(\d{4}-\d{1,2}-\d{1,2})\s+(\d{1,2}:\d{2}(?::\d{2})?)$/);
  if (jstMatch) {
    const [y, m, d] = jstMatch[1].split("-").map((n) => n.padStart(2, "0"));
    const timeParts = jstMatch[2].split(":").map((n) => n.padStart(2, "0"));
    const hh = timeParts[0] || "00";
    const mm = timeParts[1] || "00";
    const ss = timeParts[2] || "00";
    const parsed = new Date(`${y}-${m}-${d}T${hh}:${mm}:${ss}+09:00`);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  const direct = new Date(timestampRaw);
  if (!Number.isNaN(direct.getTime())) return direct.toISOString();
  return new Date().toISOString();
};

const buildPersonalTitle = (serviceType: string, wasteType: string, items: string, quantity: string): string => {
  const serviceLabel = serviceType || "回収相談";
  const detailParts: string[] = [];
  if (wasteType) detailParts.push(wasteType);
  if (items) {
    const qtySuffix = quantity ? ` (${quantity})` : "";
    detailParts.push(`${items}${qtySuffix}`);
  } else if (quantity) {
    detailParts.push(quantity);
  }
  const detailText = detailParts.join("・") || "公式LINEフォーム受付";
  const full = `【LINE・個人】${serviceLabel}：${detailText}`;
  return full.length > 90 ? `${full.slice(0, 87)}...` : full;
};

const buildCorporateTitle = (
  serviceType: string,
  industry: string,
  wasteType: string,
  collectionFrequency: string,
  preferredDate: string
): string => {
  const serviceLabel = serviceType || "回収相談";
  const detailParts: string[] = [];
  if (industry) detailParts.push(industry);
  if (wasteType) detailParts.push(wasteType);
  if (collectionFrequency) detailParts.push(collectionFrequency);
  else if (preferredDate) detailParts.push(`希望日:${preferredDate}`);
  const detailText = detailParts.join("・") || "法人回収相談";
  const full = `【LINE・法人】${serviceLabel}：${detailText}`;
  return full.length > 90 ? `${full.slice(0, 87)}...` : full;
};

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "Method Not Allowed" }, 405);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!supabaseUrl || !serviceRoleKey) {
    console.error("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");
    return jsonResponse({ error: "Server configuration error" }, 500);
  }

  const providedSecret = (req.headers.get("x-webhook-secret") ?? "").trim();
  if (!providedSecret) {
    return jsonResponse({ error: "Missing X-Webhook-Secret header" }, 401);
  }

  const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // 1. Webhook Secret を SHA-256 ハッシュで照合
  const { data: secretRow, error: secretError } = await supabaseAdmin
    .from("webhook_secrets")
    .select("secret_hash")
    .eq("key", "line_form_webhook")
    .maybeSingle();

  if (secretError || !secretRow?.secret_hash) {
    console.error("Failed to load webhook secret:", secretError);
    return jsonResponse({ error: "Webhook secret is not configured" }, 401);
  }

  const providedHash = await sha256Hex(providedSecret);
  if (!timingSafeEqual(providedHash, String(secretRow.secret_hash).toLowerCase())) {
    return jsonResponse({ error: "Unauthorized" }, 401);
  }

  // 2. JSON ペイロード解析（個人12項目 / 法人18項目 + メタデータ両対応）
  let body: Record<string, unknown>;
  try {
    const parsed = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return jsonResponse({ error: "Invalid JSON payload" }, 400);
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: "Malformed JSON body" }, 400);
  }

  // 共通項目
  const timestamp = pickField(body, ["タイムスタンプ", "timestamp"]);
  const email = pickField(body, ["メールアドレス", "email"]);
  const serviceType = pickField(body, [
    "質問1：ご希望のサービスを選択してください",
    "質問1:ご希望のサービスを選択してください",
    "serviceType",
    "service_type",
  ]);
  const wasteType = pickField(body, ["ごみの種類", "wasteType", "waste_type"]);
  const phone = pickField(body, ["電話番号", "phone", "tel"]);
  const lineDisplayName = pickField(body, ["LINE表示名", "lineDisplayName", "line_display_name"]);
  const pastUsage = pickField(body, [
    "過去に当社をご利用いただいたことはございますか？",
    "過去に当社をご利用いただいたことはございますか?",
    "pastUsage",
    "past_usage",
  ]);
  const requests = pickField(body, ["ご希望・ご質問", "requests", "remarks"]);
  const rowNumber = pickField(body, ["rowNumber", "row_number"]);
  const sheetName = pickField(body, ["sheetName", "sheet_name"]);
  const explicitFormType = pickField(body, ["formType", "form_type"]);

  // 個人専用項目
  const name = pickField(body, ["お名前", "name", "customerName"]);
  const items = pickField(body, ["廃棄したい品目", "items"]);
  const quantity = pickField(body, ["数量", "quantity"]);
  const personalAddress = pickField(body, [
    "回収先のご住所（山鹿市内に限ります）",
    "回収先のご住所(山鹿市内に限ります)",
    "personalAddress",
  ]);

  // 法人専用項目
  const companyName = pickField(body, ["会社・店舗名", "companyName", "company_name"]);
  const contactName = pickField(body, ["ご担当者名", "contactName", "contact_name"]);
  const industry = pickField(body, ["業種", "industry"]);
  const collectionFrequency = pickField(body, ["ご希望の回収頻度", "collectionFrequency", "frequency"]);
  const collectionDays = pickField(body, [
    "ご希望の回収曜日　※複数選択可",
    "ご希望の回収曜日 ※複数選択可",
    "ご希望の回収曜日",
    "collectionDays",
    "collection_days",
  ]);
  const startDate = pickField(body, ["開始ご希望日", "startDate", "start_date"]);
  const preferredDate = pickField(body, ["回収ご希望日", "preferredDate", "preferred_date"]);
  const corporateAddress = pickField(body, [
    "回収場所・排出場所の住所",
    "corporateAddress",
    "corporate_address",
  ]);
  const genericAddress = pickField(body, ["address"]);

  // 法人・個人 自動判別
  const isCorporate =
    explicitFormType.toLowerCase() === "corporate" ||
    Boolean(
      companyName ||
        contactName ||
        industry ||
        collectionFrequency ||
        collectionDays ||
        startDate ||
        preferredDate ||
        corporateAddress
    );
  const formType: "corporate" | "personal" = isCorporate ? "corporate" : "personal";

  const customerName = isCorporate
    ? companyName || contactName || lineDisplayName
    : name || lineDisplayName;

  if (!customerName) {
    return jsonResponse(
      {
        error: isCorporate
          ? "会社・店舗名、ご担当者名、またはLINE表示名が必須です"
          : "お名前またはLINE表示名が必須です",
      },
      400
    );
  }

  const address = isCorporate
    ? corporateAddress || personalAddress || genericAddress
    : personalAddress || corporateAddress || genericAddress;

  const phoneDigits = normalizePhoneDigits(phone);

  // 3. 冪等キー生成＆重複送信チェック
  const explicitSubmissionId = pickField(body, ["submissionId", "receptionId"]);
  const fingerprintSource = [
    formType,
    timestamp,
    phoneDigits || customerName,
    address,
    serviceType,
    isCorporate ? industry : items,
    isCorporate ? collectionFrequency || preferredDate : quantity,
  ].join("|");
  const fingerprintHash = await sha256Hex(fingerprintSource);
  const receptionId = explicitSubmissionId || `LINE-${fingerprintHash.slice(0, 12).toUpperCase()}`;
  const idempotencyMarker = `[LINE受付ID: ${receptionId}]`;

  const { data: existingJob, error: dupCheckError } = await supabaseAdmin
    .from("jobs")
    .select("id, customer_id, title")
    .ilike("notes", `%${idempotencyMarker}%`)
    .limit(1)
    .maybeSingle();

  if (dupCheckError) {
    console.error("Duplicate check error:", dupCheckError);
    return jsonResponse({ error: "Failed to check existing job" }, 500);
  }

  if (existingJob) {
    return jsonResponse({
      success: true,
      duplicated: true,
      isNewCustomer: false,
      formType,
      receptionId,
      customerId: existingJob.customer_id,
      jobId: existingJob.id,
      title: existingJob.title,
    });
  }

  // 4. 顧客マスター（customers）の名寄せ・新規登録（deleted_at IS NULL のみ対象）
  const { data: activeCustomers, error: customerQueryError } = await supabaseAdmin
    .from("customers")
    .select("id, name, phone, address")
    .is("deleted_at", null);

  if (customerQueryError) {
    console.error("Customer fetch error:", customerQueryError);
    return jsonResponse({ error: "Failed to query customers" }, 500);
  }

  let matchedCustomer: { id: string; name: string; phone: string | null; address: string | null } | null = null;

  if (phoneDigits && activeCustomers) {
    matchedCustomer =
      activeCustomers.find((c) => {
        const cDigits = normalizePhoneDigits(c.phone || "");
        return cDigits.length > 0 && cDigits === phoneDigits;
      }) ?? null;
  }

  if (!matchedCustomer && activeCustomers) {
    const normalizedInputName = customerName.replace(/\s+/g, "");
    matchedCustomer =
      activeCustomers.find((c) => {
        if ((c.name || "").replace(/\s+/g, "") !== normalizedInputName) return false;
        // フォーム側に電話番号があるのに、既存顧客に別の電話番号が登録済みの場合は同姓同名の別顧客とみなす
        if (phoneDigits) {
          const cDigits = normalizePhoneDigits(c.phone || "");
          if (cDigits.length > 0 && cDigits !== phoneDigits) return false;
        }
        return true;
      }) ?? null;
  }

  let customerId = "";
  let isNewCustomer = false;

  if (matchedCustomer) {
    customerId = matchedCustomer.id;
    const patch: Record<string, unknown> = {};
    // 同一電話番号のリピーター等へ最新の連絡先・住所が送信された場合は、既定の顧客欄も最新値へ自動反映
    if (phone && phone !== (matchedCustomer.phone || "")) patch.phone = phone;
    if (address && address !== (matchedCustomer.address || "")) patch.address = address;
    if (Object.keys(patch).length > 0) {
      patch.updated_at = new Date().toISOString();
      await supabaseAdmin.from("customers").update(patch).eq("id", customerId);
    }
  } else {
    isNewCustomer = true;
    const { data: insertedCustomer, error: insertCustomerError } = await supabaseAdmin
      .from("customers")
      .insert({
        name: customerName,
        phone: phone || null,
        address: address || null,
      })
      .select("id")
      .single();

    if (insertCustomerError || !insertedCustomer) {
      console.error("Customer insert error:", insertCustomerError);
      return jsonResponse({ error: "Failed to register customer" }, 500);
    }
    customerId = insertedCustomer.id;
  }

  // 5. 案件（jobs）作成：jobNotes.ts 互換 JSON で全回答項目を保存
  const sheetLocationLabel = [sheetName ? `シート: ${sheetName}` : "", rowNumber ? `行: ${rowNumber}` : ""]
    .filter(Boolean)
    .join(" / ");
  const submittedAtLine = `フォーム送信日時: ${timestamp || "不明"}${
    sheetLocationLabel ? ` (${sheetLocationLabel})` : ""
  }`;

  // 名前（会社・店舗名）・電話番号・住所は既定の顧客欄へ転記されるため、メモ欄には補足項目のみスッキリ表示
  const receptionLines = isCorporate
    ? [
        `【公式LINE・法人フォーム受付】`,
        `受付種別: ${serviceType || "未選択"}`,
        `ご担当者名: ${contactName || "未入力"} / LINE表示名: ${lineDisplayName || "未入力"}`,
        `メール: ${email || "未入力"}`,
        `業種: ${industry || "未入力"}`,
        `ごみの種類: ${wasteType || "未入力"}`,
        ...(collectionFrequency ? [`ご希望の回収頻度: ${collectionFrequency}`] : []),
        ...(collectionDays ? [`ご希望の回収曜日: ${collectionDays}`] : []),
        ...(startDate ? [`開始ご希望日: ${startDate}`] : []),
        ...(preferredDate ? [`回収ご希望日: ${preferredDate}`] : []),
        `過去利用: ${pastUsage || "未回答"}`,
        `ご希望・ご質問: ${requests || "なし"}`,
        submittedAtLine,
        idempotencyMarker,
      ]
    : [
        `【公式LINE・個人フォーム受付】`,
        `受付種別: ${serviceType || "未選択"}`,
        `LINE表示名: ${lineDisplayName || "未入力"} / メール: ${email || "未入力"}`,
        `ごみの種類: ${wasteType || "未入力"}`,
        `廃棄したい品目: ${items || "未入力"} / 数量: ${quantity || "未入力"}`,
        `過去利用: ${pastUsage || "未回答"}`,
        `ご希望・ご質問: ${requests || "なし"}`,
        submittedAtLine,
        idempotencyMarker,
      ];

  const structuredNotes = {
    stepsData: {
      reception: {
        status: "済",
        memo: isCorporate ? "公式LINE（法人）フォームより自動受付" : "公式LINE（個人）フォームより自動受付",
        worker: isCorporate ? "公式LINE（法人）" : "公式LINE（個人）",
      },
    },
    signature: null,
    receptionNote: receptionLines.join("\n"),
  };

  const title = isCorporate
    ? buildCorporateTitle(serviceType, industry, wasteType, collectionFrequency, preferredDate)
    : buildPersonalTitle(serviceType, wasteType, items, quantity);
  const receivedAtIso = parseReceivedAtIso(timestamp);

  // 注: 開始ご希望日・回収ご希望日は顧客希望日であり確定作業日ではないため scheduled_date は NULL のままとする
  const { data: insertedJob, error: insertJobError } = await supabaseAdmin
    .from("jobs")
    .insert({
      customer_id: customerId,
      title,
      status: "received",
      received_at: receivedAtIso,
      notes: JSON.stringify(structuredNotes),
    })
    .select("id, title")
    .single();

  if (insertJobError || !insertedJob) {
    console.error("Job insert error:", insertJobError);
    return jsonResponse({ error: "Failed to create job" }, 500);
  }

  // 6. 操作履歴（activity_logs）へ記録（失敗してもメイン処理は成功扱い）
  try {
    await supabaseAdmin.from("activity_logs").insert({
      profile_id: null,
      staff_name: isCorporate ? "公式LINE自動連携（法人）" : "公式LINE自動連携（個人）",
      staff_email: email || "line-webhook@system.local",
      action_type: "job_create",
      description: `公式LINE（${isCorporate ? "法人" : "個人"}）フォームより案件「${insertedJob.title}」を自動登録（顧客: ${customerName} / ${
        isNewCustomer ? "新規顧客" : "既存顧客"
      }）`,
      metadata: {
        source: "line_google_form",
        formType,
        receptionId,
        jobId: insertedJob.id,
        customerId,
        isNewCustomer,
        contactName: contactName || null,
        lineDisplayName: lineDisplayName || null,
        sheetName: sheetName || null,
        rowNumber: rowNumber || null,
      },
    });
  } catch (logErr) {
    console.warn("activity_logs insert skipped:", logErr);
  }

  return jsonResponse({
    success: true,
    duplicated: false,
    isNewCustomer,
    formType,
    receptionId,
    customerId,
    jobId: insertedJob.id,
    title: insertedJob.title,
  });
});
