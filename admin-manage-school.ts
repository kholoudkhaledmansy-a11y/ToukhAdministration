import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const RULES: Record<string, [number, number]> = {
  stu: [1, 1000000], tea: [0, 1000000], dev: [0, 1000000],
  tr: [0, 100], ac: [0, 100], net: [1, 5], sup: [1, 5],
};
// يتحقق من الحقول ويرجّع { patch } أو { error }
function buildPatch(fields: any): { patch?: Record<string, unknown>; error?: string } {
  if (!fields || typeof fields !== 'object') return { error: 'لا توجد بيانات للتعديل.' };
  const patch: Record<string, unknown> = {};
  for (const [key, [min, max]] of Object.entries(RULES)) {
    if (key in fields) {
      const v = fields[key];
      if (!Number.isInteger(v) || v < min || v > max) return { error: 'قيمة غير صحيحة: ' + key };
      patch[key] = v;
    }
  }
  if ('ch' in fields) {
    const ch = fields.ch;
    if (!Array.isArray(ch) || ch.length > 50 || !ch.every((i: unknown) => Number.isInteger(i) && (i as number) >= 0 && (i as number) < 50)) {
      return { error: 'قائمة التحديات غير صحيحة.' };
    }
    patch.ch = [...new Set(ch)];
  }
  if (!Object.keys(patch).length) return { error: 'لا توجد بيانات للتعديل.' };
  return { patch };
}
// نفس معادلة الدرجة المستخدمة في الواجهة
const num = (v: unknown, min: number, max: number) => Math.min(max, Math.max(min, Math.round(Number(v) || 0)));
function computeScore(d: Record<string, unknown>): number {
  const stu = Math.max(1, num(d.stu, 1, 1e9)), dev = num(d.dev, 0, 1e9);
  const infra = Math.min(100, Math.round(dev / stu * 400));
  const net = num(d.net, 1, 5) * 20, teach = num(d.tr, 0, 100), stud = num(d.ac, 0, 100), sup = num(d.sup, 1, 5) * 20;
  return Math.round(infra * 0.25 + net * 0.2 + teach * 0.25 + stud * 0.15 + sup * 0.15);
}
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

    // تحديد هل صاحب الطلب أدمن
    const token = (req.headers.get('Authorization') ?? '').replace('Bearer ', '');
    const { data: { user } } = await db.auth.getUser(token);
    if (!user) return reply({ error: 'سجّل الدخول أولًا.' }, 401);
    const [adminRes, body] = await Promise.all([
      db.from('admins').select('user_id').eq('user_id', user.id),
      req.json(),
    ]);
    if (adminRes.error) throw adminRes.error;
    const isAdmin = !!adminRes.data?.length;

    const { action, schoolId, name, lat, lng, fields, score, reportId } = body;
    if (!schoolId) return reply({ error: 'معرّف المدرسة مطلوب.' }, 400);

    // الأدمن يسمح له بكل العمليات. صاحب حساب المدرسة يسمح له بعمليات سجل القياسات لمدرسته فقط.
    if (!isAdmin) {
      if (!['update_report', 'delete_report', 'delete_reports'].includes(action)) {
        return reply({ error: 'غير مسموح لهذا الحساب.' }, 403);
      }
      const { data: own, error: ownError } = await db.from('schools').select('id')
        .eq('id', schoolId).eq('user_id', user.id).maybeSingle();
      if (ownError) throw ownError;
      if (!own) return reply({ error: 'غير مسموح لهذا الحساب.' }, 403);
    }

    if (action === 'update_name') {
      const clean = String(name ?? '').trim();
      if (!clean) return reply({ error: 'اسم المدرسة مطلوب.' }, 400);
      const { data, error } = await db.from('schools').update({ name: clean }).eq('id', schoolId).select('id');
      if (error) throw error;
      if (!data?.length) return reply({ error: 'المدرسة غير موجودة.' }, 404);
      return reply({ success: true });
    }

    if (action === 'update_location') {
      if (typeof lat !== 'number' || typeof lng !== 'number' || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
        return reply({ error: 'الإحداثيات غير صحيحة.' }, 400);
      }
      // الموقع محفوظ داخل data في آخر قياس للمدرسة
      const { data: last, error } = await db.from('reports').select('id, data')
        .eq('school_id', schoolId).order('created_at', { ascending: false }).limit(1).maybeSingle();
      if (error) throw error;
      if (!last) return reply({ error: 'المدرسة لم تسجل بيانات بعد.' }, 404);
      const { error: updateError } = await db.from('reports')
        .update({ data: { ...last.data, lat, lng } }).eq('id', last.id);
      if (updateError) throw updateError;
      return reply({ success: true });
    }

    if (action === 'update_data') {
      // تعديل قيم آخر قياس للمدرسة (الأرقام والتحديات) مع تحديث الدرجة
      const built = buildPatch(fields);
      if (built.error) return reply({ error: built.error }, 400);
      const patch = built.patch!;
      if (score !== undefined && (typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 100)) {
        return reply({ error: 'الدرجة غير صحيحة.' }, 400);
      }
      const { data: last, error } = await db.from('reports').select('id, data')
        .eq('school_id', schoolId).order('created_at', { ascending: false }).limit(1).maybeSingle();
      if (error) throw error;
      if (!last) return reply({ error: 'المدرسة لم تسجل بيانات بعد.' }, 404);
      const update: Record<string, unknown> = { data: { ...last.data, ...patch } };
      if (score !== undefined) update.score = Math.round(score);
      const { error: updateError } = await db.from('reports').update(update).eq('id', last.id);
      if (updateError) throw updateError;
      return reply({ success: true });
    }

    if (action === 'update_report') {
      // تعديل قياس محدد من السجل التاريخي (يجب أن يتبع نفس المدرسة)
      if (!reportId) return reply({ error: 'معرّف القياس مطلوب.' }, 400);
      const built = buildPatch(fields);
      if (built.error) return reply({ error: built.error }, 400);
      const { data: rep, error } = await db.from('reports').select('id, data')
        .eq('id', reportId).eq('school_id', schoolId).maybeSingle();
      if (error) throw error;
      if (!rep) return reply({ error: 'القياس غير موجود.' }, 404);
      const merged = { ...rep.data, ...built.patch };
      const { error: updateError } = await db.from('reports')
        .update({ data: merged, score: computeScore(merged) }).eq('id', rep.id);
      if (updateError) throw updateError;
      return reply({ success: true });
    }

    if (action === 'delete_report') {
      // حذف قياس واحد من السجل
      if (!reportId) return reply({ error: 'معرّف القياس مطلوب.' }, 400);
      const { data, error } = await db.from('reports').delete()
        .eq('id', reportId).eq('school_id', schoolId).select('id');
      if (error) throw error;
      if (!data?.length) return reply({ error: 'القياس غير موجود.' }, 404);
      return reply({ success: true });
    }

    if (action === 'delete_reports') {
      // حذف سجل القياسات كله للمدرسة (المدرسة نفسها وحسابها يبقيان)
      const { error } = await db.from('reports').delete().eq('school_id', schoolId);
      if (error) throw error;
      return reply({ success: true });
    }

    return reply({ error: 'عملية غير معروفة.' }, 400);
  } catch (err) {
    console.error(err);
    return reply({ error: 'حدث خطأ في الخادم.' }, 500);
  }
});
