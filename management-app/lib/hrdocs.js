// Staff HR documents — the manager-authored, multilingual, e-signable documents
// (warnings, policy acknowledgments, performance reviews, notices, …). This is the
// generalization of the single hard-coded Worked-Hours acknowledgment: instead of
// one policy in code, a manager authors content (optionally from a reusable
// template), picks a signing mode + enforcement, assigns it to staff, and each
// staffer reads & e-signs it. The signed PDF is filed in their staff_documents
// folder and the signing event recorded in staff_acknowledgments (policy='hr_doc').
//
// Languages: English / Spanish / Vietnamese, same as the acknowledgment. The author
// writes the authoritative version and can auto-draft the other two (lib/translate),
// reviewing before sending. The signed record captures which language was signed.

const { textPdf } = require('./pdf');

const POLICY = 'hr_doc';
const LANGS = ['en', 'es', 'vi'];
const DEFAULT_LANG = 'en';
const CATEGORIES = ['disciplinary', 'policy', 'onboarding', 'performance', 'general'];
const SIGN_MODES = ['view', 'receipt', 'agree'];
const ENFORCEMENTS = ['block', 'clockin', 'reminder'];

const normLang = (l) => (LANGS.includes(String(l || '').toLowerCase()) ? String(l).toLowerCase() : DEFAULT_LANG);
const normCategory = (c) => (CATEGORIES.includes(String(c || '').toLowerCase()) ? String(c).toLowerCase() : 'general');
const normSignMode = (m) => (SIGN_MODES.includes(String(m || '').toLowerCase()) ? String(m).toLowerCase() : 'receipt');
const normEnforcement = (e) => (ENFORCEMENTS.includes(String(e || '').toLowerCase()) ? String(e).toLowerCase() : 'clockin');

// ── Localized labels ─────────────────────────────────────────────────────────
const LANG_LABEL = { en: 'English', es: 'Español', vi: 'Tiếng Việt' };
const CATEGORY_LABEL = {
  en: { disciplinary: 'Disciplinary / corrective action', policy: 'Policy acknowledgment', onboarding: 'Onboarding / employment', performance: 'Performance & development', general: 'General notice' },
  es: { disciplinary: 'Disciplina / acción correctiva', policy: 'Reconocimiento de política', onboarding: 'Incorporación / empleo', performance: 'Desempeño y desarrollo', general: 'Aviso general' },
  vi: { disciplinary: 'Kỷ luật / hành động khắc phục', policy: 'Xác nhận chính sách', onboarding: 'Nhập việc / tuyển dụng', performance: 'Đánh giá & phát triển', general: 'Thông báo chung' },
};

// What the signer attests to, by signing mode. For 'receipt' we are explicit that a
// signature is proof of receipt, NOT necessarily agreement — important for warnings.
const ATTEST = {
  view: {
    en: 'I confirm that I have viewed this document.',
    es: 'Confirmo que he visto este documento.',
    vi: 'Tôi xác nhận rằng tôi đã xem tài liệu này.',
  },
  receipt: {
    en: 'I acknowledge that I have received and reviewed this document. My signature confirms receipt and does not necessarily indicate that I agree with its contents.',
    es: 'Reconozco que he recibido y revisado este documento. Mi firma confirma la recepción y no necesariamente indica que esté de acuerdo con su contenido.',
    vi: 'Tôi xác nhận rằng tôi đã nhận và xem tài liệu này. Chữ ký của tôi xác nhận việc đã nhận và không nhất thiết thể hiện rằng tôi đồng ý với nội dung của tài liệu.',
  },
  agree: {
    en: 'I have read, understand, and agree to this document.',
    es: 'He leído, entiendo y acepto este documento.',
    vi: 'Tôi đã đọc, hiểu và đồng ý với tài liệu này.',
  },
};
const ATTEST_HEADING = {
  view: { en: 'Confirmation of viewing', es: 'Confirmación de visualización', vi: 'Xác nhận đã xem' },
  receipt: { en: 'Acknowledgment of receipt', es: 'Acuse de recibo', vi: 'Xác nhận đã nhận' },
  agree: { en: 'Acknowledgment & agreement', es: 'Reconocimiento y aceptación', vi: 'Xác nhận & đồng ý' },
};
const ACTION_LABEL = {
  view: { en: 'Confirm viewed', es: 'Confirmar visto', vi: 'Xác nhận đã xem' },
  receipt: { en: 'Sign — acknowledge receipt', es: 'Firmar — acuse de recibo', vi: 'Ký — xác nhận đã nhận' },
  agree: { en: 'Sign & agree', es: 'Firmar y aceptar', vi: 'Ký & đồng ý' },
};

// UI chrome for the staff signing screen, per language.
const UI = {
  en: {
    readPrompt: 'Please read this document carefully before you sign.',
    nameLabel: 'Type your full name to sign', namePlaceholder: 'Your full name',
    responseLabel: 'Add a written response (optional)', responsePlaceholder: 'If you would like to add your own comments, type them here. Your response is saved with this document.',
    decline: 'I decline to sign', declineReasonLabel: 'Reason (optional)', declineConfirm: 'Record that you declined to sign? Your manager will be notified.',
    langLabel: 'Language', dueLabel: 'Please complete by', fromLabel: 'From', later: 'Later', close: 'Close',
    signedOn: 'Signed', viewPdf: 'View signed copy', required: 'Action required',
  },
  es: {
    readPrompt: 'Lea este documento con atención antes de firmar.',
    nameLabel: 'Escriba su nombre completo para firmar', namePlaceholder: 'Su nombre completo',
    responseLabel: 'Agregar una respuesta por escrito (opcional)', responsePlaceholder: 'Si desea agregar sus propios comentarios, escríbalos aquí. Su respuesta se guarda con este documento.',
    decline: 'Me niego a firmar', declineReasonLabel: 'Motivo (opcional)', declineConfirm: '¿Registrar que se negó a firmar? Se notificará a su gerente.',
    langLabel: 'Idioma', dueLabel: 'Complete antes del', fromLabel: 'De', later: 'Más tarde', close: 'Cerrar',
    signedOn: 'Firmado', viewPdf: 'Ver copia firmada', required: 'Acción requerida',
  },
  vi: {
    readPrompt: 'Vui lòng đọc kỹ tài liệu này trước khi ký.',
    nameLabel: 'Nhập họ tên đầy đủ của bạn để ký', namePlaceholder: 'Họ và tên của bạn',
    responseLabel: 'Thêm phản hồi bằng văn bản (không bắt buộc)', responsePlaceholder: 'Nếu bạn muốn thêm ý kiến của mình, hãy nhập vào đây. Phản hồi của bạn được lưu cùng tài liệu này.',
    decline: 'Tôi từ chối ký', declineReasonLabel: 'Lý do (không bắt buộc)', declineConfirm: 'Ghi nhận rằng bạn từ chối ký? Quản lý của bạn sẽ được thông báo.',
    langLabel: 'Ngôn ngữ', dueLabel: 'Vui lòng hoàn tất trước', fromLabel: 'Từ', later: 'Để sau', close: 'Đóng',
    signedOn: 'Đã ký', viewPdf: 'Xem bản đã ký', required: 'Cần xử lý',
  },
};

// PDF labels per language.
const PDF_T = {
  en: { signatureHeading: 'Electronic signature', signedBy: 'Signed by (typed name):', employee: 'Employee of record:', dateTime: 'Date & time signed:', language: 'Language signed:', method: 'Signature method:', methodVal: 'Typed name + checkbox (electronic)', docRef: 'Document reference:', recordId: 'Record ID:', responseHeading: 'Employee response', footer: 'This document is an electronic record generated by the Pho Ha Noi system at the time of signing and stored in the employee’s document folder.' },
  es: { signatureHeading: 'Firma electrónica', signedBy: 'Firmado por (nombre escrito):', employee: 'Empleado titular:', dateTime: 'Fecha y hora de firma:', language: 'Idioma firmado:', method: 'Método de firma:', methodVal: 'Nombre escrito + casilla (electrónico)', docRef: 'Referencia del documento:', recordId: 'ID del registro:', responseHeading: 'Respuesta del empleado', footer: 'Este documento es un registro electrónico generado por el sistema de Pho Ha Noi en el momento de la firma y almacenado en la carpeta de documentos del empleado.' },
  vi: { signatureHeading: 'Chữ ký điện tử', signedBy: 'Người ký (tên đã nhập):', employee: 'Nhân viên:', dateTime: 'Ngày & giờ ký:', language: 'Ngôn ngữ đã ký:', method: 'Phương thức ký:', methodVal: 'Tên đã nhập + ô đánh dấu (điện tử)', docRef: 'Tham chiếu tài liệu:', recordId: 'Mã bản ghi:', responseHeading: 'Phản hồi của nhân viên', footer: 'Tài liệu này là bản ghi điện tử được tạo bởi hệ thống Phở Hà Nội tại thời điểm ký và được lưu trong thư mục hồ sơ của nhân viên.' },
};

// Parse/normalize the stored body JSON → { en:{title,body}, es:{...}, vi:{...} }.
function parseBody(raw) {
  let b = {};
  try { b = typeof raw === 'string' ? JSON.parse(raw || '{}') : (raw || {}); } catch { b = {}; }
  const out = {};
  for (const l of LANGS) {
    const v = b[l] || {};
    out[l] = { title: String(v.title || '').trim(), body: String(v.body || '') };
  }
  return out;
}
// Pick the best localized content for a target language, falling back to the
// primary language then any filled language, so a staffer never sees an empty page.
function pickLang(body, lang, primary) {
  const b = parseBody(body);
  const order = [lang, primary || DEFAULT_LANG, DEFAULT_LANG, ...LANGS];
  for (const l of order) { if (b[l] && b[l].body && b[l].body.trim()) return { lang: l, title: b[l].title, body: b[l].body }; }
  const l = primary || DEFAULT_LANG;
  return { lang: l, title: b[l] ? b[l].title : '', body: b[l] ? b[l].body : '' };
}
// Which languages actually have content.
function filledLangs(body) {
  const b = parseBody(body);
  return LANGS.filter((l) => b[l] && b[l].body && b[l].body.trim());
}

// Everything the frontend needs to render dropdowns / the signing screen.
function meta() {
  return {
    languages: LANGS.map((l) => ({ code: l, label: LANG_LABEL[l] })),
    categories: CATEGORIES.map((c) => ({ key: c, label: CATEGORY_LABEL.en[c] })),
    categoryLabels: CATEGORY_LABEL,
    signModes: SIGN_MODES.map((m) => ({ key: m, label: ATTEST_HEADING[m].en, attest: ATTEST[m].en, action: ACTION_LABEL[m].en })),
    enforcements: [
      { key: 'block', label: 'Required first — must complete before using the app' },
      { key: 'clockin', label: 'Prompt at clock-in + banner until done' },
      { key: 'reminder', label: 'Reminder only (message + banner)' },
    ],
    attest: ATTEST, attestHeading: ATTEST_HEADING, actionLabel: ACTION_LABEL, ui: UI,
  };
}

// ── Chunked translation (lib/translate caps at ~500 chars/request) ─────────────
// Split long text into <=450-char pieces at paragraph, then sentence, boundaries so
// a multi-paragraph document can be machine-drafted. Never throws: a chunk that
// fails keeps its original text and flags `partial` so the author knows to check it.
function chunkText(text, max = 450) {
  const out = [];
  for (const para of String(text || '').split(/\n/)) {
    if (para.length <= max) { out.push(para); continue; }
    let buf = '';
    for (const sent of para.split(/(?<=[.!?。？！])\s+/)) {
      if ((buf + ' ' + sent).trim().length <= max) { buf = (buf ? buf + ' ' : '') + sent; }
      else { if (buf) out.push(buf); if (sent.length <= max) { buf = sent; } else { for (let i = 0; i < sent.length; i += max) out.push(sent.slice(i, i + max)); buf = ''; } }
    }
    if (buf) out.push(buf);
  }
  return out;
}
// Run async tasks with bounded concurrency, preserving the input order of results.
async function mapPool(items, concurrency, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); } };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return out;
}
async function translateLong(translateFn, text, from, to, concurrency = 4) {
  if (!String(text || '').trim()) return { text: '', partial: false };
  const chunks = chunkText(text);
  let partial = false;
  // Translate chunks a few at a time (order preserved). One retry absorbs the
  // occasional transient failure/rate-limit; a chunk that still fails keeps its
  // original text and flags `partial` so the author knows to check it.
  const parts = await mapPool(chunks, concurrency, async (c) => {
    if (!c.trim()) return c;
    for (let attempt = 0; attempt < 2; attempt++) {
      try { const r = await translateFn(c, from, to); if (r && r.text) return r.text; }
      catch { /* fall through to retry / give up */ }
      if (attempt === 0) await new Promise((res) => setTimeout(res, 400));
    }
    partial = true; return c;
  });
  return { text: parts.join('\n'), partial };
}

// ── Signed-document PDF ────────────────────────────────────────────────────────
// sig: { docId, version, category, signMode, title, body, employeeName, employeeRef,
//        fullName, signedAtLabel, ip, userAgent, assignmentId, lang, responseText }
async function renderDocPdf(sig) {
  const lang = normLang(sig.lang);
  const T = PDF_T[lang];
  const mode = normSignMode(sig.signMode);
  const blocks = [
    { h1: 'Phở Hà Nội' },
    { h2: sig.title || '(Untitled document)' },
    { small: `${CATEGORY_LABEL[lang][normCategory(sig.category)]} · ${T.docRef} HR-${sig.docId}` + (sig.version ? ` v${sig.version}` : '') },
    { rule: true },
  ];
  for (const para of String(sig.body || '').split(/\n/)) {
    if (para.trim()) blocks.push({ p: para }); else blocks.push({ gap: 6 });
  }
  blocks.push({ gap: 6 }, { rule: true }, { h2: ATTEST_HEADING[mode][lang] }, { p: ATTEST[mode][lang] });
  if (sig.responseText && sig.responseText.trim()) {
    blocks.push({ gap: 4 }, { h2: T.responseHeading });
    for (const para of String(sig.responseText).split(/\n/)) { if (para.trim()) blocks.push({ p: para }); else blocks.push({ gap: 4 }); }
  }
  blocks.push({ gap: 8 }, { rule: true }, { h2: T.signatureHeading });
  blocks.push({ kv: [T.signedBy, sig.fullName || ''] });
  blocks.push({ kv: [T.employee, (sig.employeeName || '') + (sig.employeeRef ? `  (${sig.employeeRef})` : '')] });
  blocks.push({ kv: [T.dateTime, sig.signedAtLabel || ''] });
  blocks.push({ kv: [T.language, LANG_LABEL[lang]] });
  blocks.push({ kv: [T.method, T.methodVal] });
  blocks.push({ kv: [T.recordId, sig.assignmentId ? `HR-${sig.docId}-${sig.assignmentId}` : '—'] });
  blocks.push({ gap: 10 });
  blocks.push({ small: T.footer + (sig.ip ? `  IP: ${sig.ip}.` : '') + (sig.userAgent ? `  ${sig.userAgent}` : '') });
  return textPdf(blocks, { title: `${sig.title || 'Document'} (HR-${sig.docId})` });
}

// ── Built-in template library ──────────────────────────────────────────────────
// Plain-English starting points with [bracketed] fill-in hints the author replaces
// while editing. The author writes/edits the authoritative wording and (for non-
// English staff) auto-drafts + reviews the Spanish/Vietnamese versions before
// sending. NOT legal advice — the legally-loaded templates (wage notice, arbitration,
// at-will, meal-break) should be reviewed by HR/counsel for your state before use.
const TEMPLATES = [
  // Disciplinary / corrective action
  { key: 'disc_verbal', category: 'disciplinary', sign_mode: 'receipt', allow_response: 1, title: 'Documented Verbal Warning',
    body: 'Date: [date]\nEmployee: [employee name]\nLocation: [location]\nIssued by: [manager name]\n\nThis is a written record of a verbal warning given to you regarding the following:\n\n[Describe the conduct or performance issue, with dates and specifics.]\n\nExpected going forward:\n[State clearly what must change and by when.]\n\nThis is the first step of our corrective-action process. Further issues of this kind may lead to additional disciplinary action, up to and including termination. Signing below confirms you received and reviewed this notice; it does not mean you agree with it. You may add your own comments in the response box.' },
  { key: 'disc_written', category: 'disciplinary', sign_mode: 'receipt', allow_response: 1, title: 'Written Warning',
    body: 'Date: [date]\nEmployee: [employee name]\nLocation: [location]\nIssued by: [manager name]\n\nThis written warning is being issued for the following:\n\n[Describe the policy violation or performance issue, including dates, what happened, and any prior discussions.]\n\nPolicy / standard involved:\n[Name the policy or standard that was not met.]\n\nRequired corrective action:\n[State what must change, specific expectations, and the date by which improvement is expected.]\n\nConsequence of no improvement:\nFailure to correct this may result in further disciplinary action, up to and including termination of employment.\n\nSigning below confirms you received and reviewed this warning. It does not mean you agree with it — you may add your written response below.' },
  { key: 'disc_final', category: 'disciplinary', sign_mode: 'receipt', allow_response: 1, title: 'Final Written Warning',
    body: 'Date: [date]\nEmployee: [employee name]\nLocation: [location]\nIssued by: [manager name]\n\nThis is a FINAL written warning. Despite prior discussion(s) and/or warning(s), the following issue has continued or recurred:\n\n[Describe the issue and reference the prior warnings by date.]\n\nThis is the last step before termination. The following must change immediately:\n[State the exact expectations and the review date.]\n\nAny further violation of this kind, or failure to meet these expectations, may result in termination of employment without further warning.\n\nSigning below confirms receipt and review of this notice. It does not indicate agreement; you may add your response below.' },
  { key: 'disc_pip', category: 'disciplinary', sign_mode: 'agree', allow_response: 1, title: 'Performance Improvement Plan (PIP)',
    body: 'Employee: [employee name]\nPosition: [position]\nLocation: [location]\nPlan period: [start date] to [review date]\nManager: [manager name]\n\nAreas needing improvement:\n[List the specific performance gaps.]\n\nGoals and measurable expectations:\n1. [Goal — how it will be measured]\n2. [Goal — how it will be measured]\n\nSupport provided:\n[Training, coaching, resources, check-in schedule.]\n\nReview: We will meet on [date] to review progress. Meeting the goals in this plan is required to remain in your role. Signing indicates you understand this plan and the expectations it sets.' },
  { key: 'disc_suspension', category: 'disciplinary', sign_mode: 'receipt', allow_response: 1, title: 'Suspension Notice',
    body: 'Date: [date]\nEmployee: [employee name]\nLocation: [location]\nIssued by: [manager name]\n\nYou are being placed on [paid / unpaid] suspension effective [start date] through [end date], for the following reason:\n\n[State the reason.]\n\nDuring the suspension you are not to perform work or be on the premises except as arranged with management. You are expected to return to your regular schedule on [return date] unless notified otherwise.\n\nSigning below confirms you received this notice.' },
  { key: 'disc_attendance', category: 'disciplinary', sign_mode: 'receipt', allow_response: 1, title: 'Attendance / No-Call-No-Show Warning',
    body: 'Date: [date]\nEmployee: [employee name]\nLocation: [location]\n\nOur records show the following attendance issue(s):\n[List dates of lateness, absence, or no-call-no-show.]\n\nOur attendance policy requires [state the expectation — e.g. notifying your manager at least 2 hours before your shift]. Reliable attendance is essential to serving our guests and supporting your team.\n\nContinued attendance problems may lead to further disciplinary action, up to and including termination. Signing confirms you received and reviewed this notice.' },
  { key: 'disc_cash', category: 'disciplinary', sign_mode: 'receipt', allow_response: 1, title: 'Cash / Register Discrepancy Notice',
    body: 'Date: [date]\nEmployee: [employee name]\nLocation: [location]\nShift / register: [details]\n\nA discrepancy was identified in cash handling as follows:\n[Describe the shortage/overage, amount, and date.]\n\nOur cash-handling policy requires [state the expectation]. This notice documents the discrepancy and the expectation going forward. Signing confirms receipt and review; you may add your response below.' },
  { key: 'disc_incident', category: 'disciplinary', sign_mode: 'receipt', allow_response: 1, title: 'Incident / Investigation Report',
    body: 'Date of incident: [date]   Time: [time]   Location: [location]\nReported by: [name]\nEmployee(s) involved: [names]\n\nWhat happened:\n[Factual description of the incident.]\n\nWitnesses:\n[Names / statements.]\n\nAction taken / next steps:\n[Describe.]\n\nSigning confirms you have reviewed this report. You may add your own account in the response box.' },
  { key: 'disc_termination', category: 'disciplinary', sign_mode: 'receipt', allow_response: 1, title: 'Notice of Termination',
    body: 'Date: [date]\nEmployee: [employee name]\nLocation: [location]\n\nThis notice confirms that your employment with Pho Ha Noi ends effective [date], for the following reason:\n\n[State the reason, or "This is a separation of employment."]\n\nFinal pay: [explain timing per state law].\nReturn of property: [uniform, keys, badge, etc.].\nBenefits / COBRA: [if applicable].\n\nSigning below confirms you received this notice. It does not indicate agreement.' },

  // Policy acknowledgments
  { key: 'pol_handbook', category: 'policy', sign_mode: 'agree', allow_response: 0, title: 'Employee Handbook Acknowledgment',
    body: 'I acknowledge that I have received access to the Pho Ha Noi Employee Handbook. I understand it is my responsibility to read it and to follow the policies it contains, and that the policies may be updated from time to time. I understand that nothing in the handbook creates a contract of employment and that my employment is at-will, as permitted by law.\n\nIf I have questions about any policy, I will ask my manager.' },
  { key: 'pol_conduct', category: 'policy', sign_mode: 'agree', allow_response: 0, title: 'Code of Conduct',
    body: 'I agree to conduct myself professionally and respectfully toward guests, coworkers, and managers. I will follow all company policies, act with honesty and integrity, protect company and guest property, and help maintain a safe, welcoming environment. I understand that violations of this Code may result in disciplinary action up to and including termination.' },
  { key: 'pol_harassment', category: 'policy', sign_mode: 'agree', allow_response: 0, title: 'Anti-Harassment & Anti-Discrimination Policy',
    body: 'Pho Ha Noi is committed to a workplace free of harassment and discrimination based on any protected characteristic. Harassment, discrimination, and retaliation are prohibited.\n\nIf I experience or witness such conduct, I will report it to my manager, or to [HR contact / phone]. Reports will be taken seriously and investigated, and retaliation for a good-faith report is prohibited.\n\nBy signing, I confirm I have read, understand, and agree to follow this policy.' },
  { key: 'pol_foodsafety', category: 'policy', sign_mode: 'agree', allow_response: 0, title: 'Food Safety & Allergen Policy',
    body: 'I agree to follow all food-safety practices required for my role, including proper handwashing, time and temperature control, avoiding cross-contamination, correct labeling and dating, and reporting any illness or symptoms before my shift as required. I understand I must take allergen requests seriously and follow the kitchen’s allergen procedures. I will complete any required food-handler certification.' },
  { key: 'pol_alcohol', category: 'policy', sign_mode: 'agree', allow_response: 0, title: 'Responsible Alcohol Service Policy',
    body: 'I agree to serve alcohol responsibly and lawfully: to check valid ID for anyone who appears under the required age, to refuse service to anyone who is intoxicated or underage, and to follow all applicable laws and my responsible-beverage-service training. I understand that violations put our guests, our license, and my employment at risk.' },
  { key: 'pol_breaks', category: 'policy', sign_mode: 'agree', allow_response: 0, title: 'Timekeeping, Meal & Rest Break Policy',
    body: 'I agree to accurately record all my time worked by clocking in and out, and never to clock in or out for another employee. I understand I am entitled to meal and rest breaks as required by law, that I should take them as scheduled, and that I must clock out and back in for meal periods. If I am ever unable to take a required break, I will notify my manager so it can be recorded and corrected.\n\n[Adjust this policy to your state’s meal/rest-break rules; California has specific requirements.]' },
  { key: 'pol_tips', category: 'policy', sign_mode: 'agree', allow_response: 0, title: 'Tip Pooling / Tip Credit Policy',
    body: 'This document explains how tips are handled at our location:\n[Describe the tip pool, which positions participate, how tips are distributed, and any tip credit applied, consistent with federal and state law.]\n\nBy signing, I confirm I have had this policy explained to me, understand how my tips are handled, and agree to follow it. [Have this reviewed against current wage-and-hour law.]' },
  { key: 'pol_dresscode', category: 'policy', sign_mode: 'receipt', allow_response: 0, title: 'Dress Code & Grooming Standards',
    body: 'I understand and agree to follow the dress code and grooming standards for my position: [describe uniform, footwear, hair/beard/hygiene, jewelry, and name tag requirements]. I will come to each shift in clean, complete uniform and ready to work.' },
  { key: 'pol_phone', category: 'policy', sign_mode: 'agree', allow_response: 0, title: 'Cell Phone & Social Media Policy',
    body: 'I agree to keep personal cell-phone use off the floor and limited to breaks, except as needed for work. I will not photograph or record guests or coworkers without permission, and I will not post anything that discloses confidential company or guest information or that disparages the company, guests, or coworkers. I understand I remain responsible for my public posts.' },
  { key: 'pol_confidentiality', category: 'policy', sign_mode: 'agree', allow_response: 0, title: 'Confidentiality & POS Access',
    body: 'I agree to keep confidential all non-public company information, including recipes, pricing, sales data, guest information, and system credentials. I will use my POS/system login only for my own work, will not share my password, and will not access data I do not need for my job. I understand that misuse may result in disciplinary action and may be unlawful.' },
  { key: 'pol_drugfree', category: 'policy', sign_mode: 'agree', allow_response: 0, title: 'Drug- & Alcohol-Free Workplace',
    body: 'I understand that reporting to work under the influence of alcohol or illegal drugs, or using them while on duty, is prohibited and endangers our guests and team. I agree to comply with this policy and understand that violations may result in disciplinary action up to and including termination, consistent with applicable law.' },

  // Onboarding / employment
  { key: 'onb_atwill', category: 'onboarding', sign_mode: 'agree', allow_response: 0, title: 'At-Will Employment Acknowledgment',
    body: 'I understand and agree that my employment with Pho Ha Noi is "at-will," meaning that either I or the company may end the employment relationship at any time, with or without cause or notice, to the extent permitted by law. I understand that no manager or representative has authority to change this except in a signed written agreement. [Confirm wording against your state law.]' },
  { key: 'onb_jobdesc', category: 'onboarding', sign_mode: 'receipt', allow_response: 1, title: 'Job Description Acknowledgment',
    body: 'Position: [position]\nReports to: [manager/title]\n\nKey responsibilities:\n[List the main duties of the role.]\n\nPhysical / schedule requirements:\n[e.g. standing for long periods, lifting up to __ lbs, weekend/evening availability.]\n\nBy signing, I confirm I have received and reviewed the job description for my position and understand what is expected of me.' },
  { key: 'onb_wage', category: 'onboarding', sign_mode: 'receipt', allow_response: 0, title: 'Wage / Pay-Rate Notice',
    body: 'Employee: [employee name]\nEffective date: [date]\n\nPay rate: $[rate] per [hour]\nOvertime rate (if applicable): $[rate]\nRegular payday: [schedule]\nAllowances claimed (if any): [tip credit / meal, etc.]\n\nThis notice confirms your pay information. Please review it for accuracy and tell your manager right away if anything is incorrect. [This must comply with your state’s wage-notice law — e.g. California Labor Code 2810.5.]' },
  { key: 'onb_mealwaiver', category: 'onboarding', sign_mode: 'agree', allow_response: 0, title: 'Meal-Period Waiver',
    body: '[Use only where permitted by your state’s law and review with counsel.]\n\nOn days when my total shift is no more than [6] hours, I voluntarily agree to waive my meal period. I understand this waiver is voluntary, that I may revoke it at any time in writing, and that it does not apply to longer shifts for which a meal period is required.' },
  { key: 'onb_emergency', category: 'onboarding', sign_mode: 'view', allow_response: 1, title: 'Emergency Contact Information',
    body: 'Please provide your emergency contact so we can reach someone on your behalf if needed:\n\nName: [          ]\nRelationship: [          ]\nPhone: [          ]\nAlternate phone: [          ]\n\nYou can type this in the response box below. This information is kept confidential and used only in an emergency.' },
  { key: 'onb_equipment', category: 'onboarding', sign_mode: 'receipt', allow_response: 0, title: 'Equipment / Key / Uniform Issuance & Return',
    body: 'I acknowledge that I have been issued the following company property:\n[List items: keys, badge, uniform pieces, device, etc.]\n\nI agree to take reasonable care of these items and to return all of them in good condition when my employment ends or upon request. I understand I am responsible for lost or damaged items as permitted by law.' },

  // Performance & development
  { key: 'perf_review', category: 'performance', sign_mode: 'receipt', allow_response: 1, title: 'Performance Review / Evaluation',
    body: 'Employee: [employee name]\nPosition: [position]\nReview period: [start] to [end]\nReviewer: [manager name]\n\nStrengths:\n[What this employee does well.]\n\nAreas for growth:\n[Where improvement would help.]\n\nGoals for next period:\n1. [Goal]\n2. [Goal]\n\nOverall rating: [rating]\n\nSigning confirms that this review was discussed with you and that you received a copy. It does not necessarily mean you agree — please add any comments in the response box.' },
  { key: 'perf_probation', category: 'performance', sign_mode: 'receipt', allow_response: 1, title: '90-Day Probationary Review',
    body: 'Employee: [employee name]\nStart date: [date]   Review date: [date]\n\nSummary of the first 90 days:\n[Attendance, quality of work, teamwork, guest service, areas to develop.]\n\nDecision: [Successfully completed introductory period / Extend / Other]\n\nSigning confirms this review was discussed with you and you received a copy. Add any comments below.' },
  { key: 'perf_recognition', category: 'performance', sign_mode: 'view', allow_response: 1, title: 'Recognition / Commendation',
    body: 'Date: [date]\nEmployee: [employee name]\n\nThank you! This note recognizes your great work:\n[Describe what the employee did well and the impact it had.]\n\nWe appreciate you and the example you set for the team. Keep it up!' },
  { key: 'perf_paychange', category: 'performance', sign_mode: 'receipt', allow_response: 0, title: 'Promotion / Pay-Change Notice',
    body: 'Employee: [employee name]\nEffective date: [date]\n\n[Previous position / rate] → [new position / rate]\n\nThis notice confirms a change to your position and/or pay as shown above. Congratulations, and thank you for your contributions. Please review for accuracy and let your manager know if anything is incorrect.' },

  // General
  { key: 'gen_notice', category: 'general', sign_mode: 'receipt', allow_response: 0, title: 'General Notice / Memo',
    body: 'Date: [date]\nTo: [team / location]\nFrom: [manager name]\nRe: [subject]\n\n[Write your message here.]\n\nPlease acknowledge that you have read this notice.' },
  { key: 'gen_policyupdate', category: 'general', sign_mode: 'agree', allow_response: 0, title: 'Policy Update Notice',
    body: 'Effective date: [date]\n\nWe are updating the following policy:\n[Name the policy and summarize what is changing and why.]\n\nWhat this means for you:\n[Describe the practical change.]\n\nBy signing, I confirm I have read and understand this update and agree to follow the revised policy.' },
  { key: 'gen_schedule', category: 'general', sign_mode: 'receipt', allow_response: 1, title: 'Schedule-Change Acknowledgment',
    body: 'Employee: [employee name]\nEffective: [date]\n\nYour schedule is changing as follows:\n[Describe the change — days, times, location.]\n\nSigning confirms you have been informed of this change. If it creates a conflict, please tell your manager right away using the response box.' },
  { key: 'gen_training', category: 'general', sign_mode: 'agree', allow_response: 0, title: 'Training Completion Acknowledgment',
    body: 'Training: [name of training]\nDate completed: [date]\n\nBy signing, I confirm that I completed the training named above, that I had the chance to ask questions, and that I understand and agree to apply what it covered in my work.' },
  { key: 'gen_returntowork', category: 'general', sign_mode: 'receipt', allow_response: 1, title: 'Return-to-Work Acknowledgment',
    body: 'Employee: [employee name]\nReturn date: [date]\n\nWelcome back. This confirms your return to work on the date above [with/without] restrictions:\n[List any accommodations or restrictions, if provided.]\n\nSigning confirms you received this notice. Please add any questions or concerns in the response box.' },
];

// Seed the built-in templates idempotently (INSERT OR IGNORE by template_key).
function seedTemplates(db) {
  try {
    const ins = db.prepare(`INSERT OR IGNORE INTO hr_documents
      (kind, template_key, category, title, body, primary_lang, sign_mode, enforcement, allow_response, status, author_id)
      VALUES ('template', ?, ?, ?, ?, 'en', ?, 'clockin', ?, 'template', NULL)`);
    for (const t of TEMPLATES) {
      const body = JSON.stringify({ en: { title: t.title, body: t.body }, es: { title: '', body: '' }, vi: { title: '', body: '' } });
      ins.run(t.key, t.category, t.title, body, t.sign_mode, t.allow_response ? 1 : 0);
    }
  } catch (e) { console.error('seedTemplates failed:', e.message); }
}

module.exports = {
  POLICY, LANGS, DEFAULT_LANG, CATEGORIES, SIGN_MODES, ENFORCEMENTS,
  LANG_LABEL, CATEGORY_LABEL, ATTEST, ATTEST_HEADING, ACTION_LABEL, UI,
  normLang, normCategory, normSignMode, normEnforcement,
  parseBody, pickLang, filledLangs, meta, translateLong, chunkText, renderDocPdf,
  TEMPLATES, seedTemplates,
};
