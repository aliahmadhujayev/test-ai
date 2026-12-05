# test.ai

Universitet yakuniy imtihon testlarini sun'iy intellekt (AI) yordamida yaratish va yechish platformasi.

## Imkoniyatlar

- **Savollarni yuklash**: `.docx`, `.pdf`, `.txt`, `.md`, `.csv`, `.json`, `.html` fayllarni yuklash yoki matn ko‘rinishida joylash.
- **1 to‘g‘ri + 3 noto‘g‘ri javob**: AI har bir savolning to‘g‘ri javobini topadi, uzunligi va uslubi bir xil bo‘lgan 3 ta chalg‘ituvchi noto‘g‘ri variant hamda qisqa izoh tuzib beradi.
- **Mashq va Imtihon rejimlari**: Izohli mashq rejimi, taymerli imtihon rejimi, xatolar ustida ishlash, tahrirlash va `TXT` / `JSON` / `PDF (Chop etish)` eksport.
- **Zero-dependency Node.js**: Tashqi npm paketlarsiz sof Node.js (v20+) da ishlaydi.

## Ishga tushirish

1. `.env.example` dan `.env` fayl yarating va API kalitingizni kiriting:
   ```env
   GEMINI_API_KEY=your_api_key_here
   PORT=3000
   ```
   *(Yoki kalitni veb-interfeysdagi **AI Sozlamalari** oynasi orqali kiriting.)*

2. Serverni ishga tushiring:
   ```bash
   node server.js
   ```

3. Brauzerda oching: `http://127.0.0.1:3000`

## Vercel’ga joylash (Hosting)

1. Vercel’da **Add New Project** → `test-ai` repozitoriysini tanlang.
2. **Environment Variables** bo‘limiga `GEMINI_API_KEY` qo‘shing (yoki sayt ichidagi **AI Sozlamalari** dan kiriting).
3. **Deploy** tugmasini bosing. Testlar brauzerning `localStorage` xotirasida saqlanadi.

