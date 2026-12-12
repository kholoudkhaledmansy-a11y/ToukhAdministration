import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

    // تأكد أن صاحب الطلب أدمن
    const token = (req.headers.get('Authorization') ?? '').replace('Bearer ', '');
    const { data: { user } } = await db.auth.getUser(token);
    if (!user) return reply({ error: 'سجّل الدخول أولًا.' }, 401);
    const { data: admins, error: adminError } = await db.from('admins').select('user_id').eq('user_id', user.id);
    if (adminError) throw adminError;
    if (!admins?.length) return reply({ error: 'غير مسموح لهذا الحساب.' }, 403);

    const { action, schoolId, name, lat, lng } = await req.json();
    if (!schoolId) return reply({ error: 'معرّف المدرسة مطلوب.' }, 400);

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

    return reply({ error: 'عملية غير معروفة.' }, 400);
  } catch (err) {
    console.error(err);
    return reply({ error: 'حدث خطأ في الخادم.' }, 500);
  }
});
