# สรุปโครงการพัฒนาระบบนิเทศออนไลน์

เอกสารนี้เป็นเอกสารส่งต่องานสำหรับนักพัฒนา Platform และผู้ดูแลระบบ เพื่อให้เข้าใจขอบเขต สถาปัตยกรรม ข้อมูล และแนวทางพัฒนาร่วมกันของโครงการพัฒนาระบบนิเทศออนไลน์เพื่อพัฒนาคุณภาพการศึกษาจังหวัดนราธิวาส

สถานะอ้างอิง: Portal commit `2adec44` บน `main`, ระบบโรงเรียนเอกชน commit `0b764b6` และ Apps Script deployment Version 81

## 1. ภาพรวมโครงการ

โครงการนี้เป็น Platform กลางสำหรับการนิเทศ ติดตาม ตรวจเยี่ยมชั้นเรียน และบันทึกผลการพัฒนาสถานศึกษาทุกสังกัดในจังหวัดนราธิวาส โดยมี web portal เป็นจุดเริ่มต้นเดียว แล้วเชื่อมไปยังระบบนิเทศเฉพาะสังกัดแต่ละระบบ

ข้อมูลกลางเก็บใน Google Sheet: [ฐานข้อมูลโครงการนิเทศออนไลน์จังหวัดนราธิวาส](https://docs.google.com/spreadsheets/d/1qk9eLhwKgPvh2fLwWNSthV4JKyDkJGqJojhLDus5460/edit?usp=sharing)

ขอบเขตของ Platform มี 7 กลุ่มเป้าหมาย:

1. โรงเรียนเอกชนในระบบ
2. โรงเรียนรัฐบาลประถมศึกษา
3. โรงเรียนตำรวจตระเวนชายแดน (ตชด.)
4. โรงเรียนรัฐบาลมัธยมศึกษา
5. โรงเรียนสังกัดเทศบาล
6. สถาบันปอเนาะ
7. ศูนย์การศึกษาอิสลามประจำมัสยิด (ตาดีกา/ศอม.)

การแบ่งระบบในระยะปัจจุบัน:

- Portal กลาง: `nited2026` — รวมทางเข้าสู่ระบบและแสดงสถานะการเชื่อมต่อ
- ระบบโรงเรียนเอกชน: `nitedopec2026` — แบบนิเทศเต็มรูปแบบเดิมและแบบนิเทศทั่วไประดับพื้นที่
- ระบบปอเนาะ: `nitedpondok2026` — เชื่อมจาก Portal แล้ว
- ระบบตาดีกา/ศอม.: `nitedtadika2026` — เชื่อมจาก Portal แล้ว
- ระบบโรงเรียนรัฐบาลมัธยมศึกษา: `nited-sesaonara` ([สพม.นราธิวาส](https://nited-sesaonara.narapeo96000.workers.dev/)) — เชื่อมจาก Portal แล้ว เป็น Cloudflare Worker + D1 ใช้บัญชีผู้ใช้แยก สถิติสาธารณะอยู่ที่ `GET /api/stats` (เฉพาะยอดรวม)
- ระบบโรงเรียนรัฐบาลประถมศึกษา: `nited-pa` ([ว PA](https://narapeo96000.github.io/nited-pa/)) — เชื่อมจาก Portal แล้ว ใช้ชีต `EduSupervision_DB` และบัญชีผู้ใช้ของตัวเอง ไม่ใช้ชีต `USERS` ร่วมกับระบบอื่น สถิติสาธารณะ (`getDashboardStats`) มีเฉพาะจำนวนครั้งที่นิเทศ
- ระบบ ตชด. และเทศบาล — ยังไม่แสดงใน Portal (นำการ์ดออก 24 ธ.ค. 2569)

## 2. สถาปัตยกรรมระบบ

```text
ผู้ใช้ (มือถือ/แท็บเล็ต/คอมพิวเตอร์)
          |
          v
GitHub Pages Portal: github.com/narapeo96000/nited2026
  └─ index.html: การ์ด 5 ระบบ, สถิติรวม, สถานะพร้อมใช้/รอเชื่อมต่อ
          |
          ├─ ระบบโรงเรียนเอกชน: github.com/narapeo96000/nitedopec2026
          │    ├─ app.js       login, state, API client, dashboard, แผนที่, Preview PDF
          │    ├─ tabs.js      แบบฟอร์ม, ประวัติ, upload, คู่มือออนไลน์
          │    └─ render.js    helper ช่องข้อมูล
          |
          ├─ ระบบปอเนาะ: nitedpondok2026
          └─ ระบบตาดีกา: nitedtadika2026
          |
          v
Google Apps Script Web Apps ของแต่ละระบบ
  ├─ doPost()              router ของ API
  ├─ Google Sheets         ข้อมูลผู้ใช้/สถานศึกษา/ผลนิเทศ/สถิติ
  ├─ Google Drive          ไฟล์หลักฐานแยกตามรหัสสถานศึกษา
  └─ Gemini API             ผู้ช่วย AI (เฉพาะระบบที่เปิดใช้)
```

Portal เป็น orchestration layer ไม่ควรคัดลอกฐานข้อมูลทุกระบบมาไว้ในหน้าเดียวโดยตรง ให้แต่ละระบบเป็นเจ้าของข้อมูลและ API ของตนเอง แล้ว Portal เรียกเฉพาะ public statistics/health status ที่ได้รับอนุญาต

หมายเหตุ: หน้าเว็บปัจจุบันใช้ CSS ที่เขียนไว้ใน `index.html` เป็นหลัก ไม่พบ source ของ Tailwind ใน checkout นี้ หาก Platform จะย้ายไป Tailwind ควรกำหนด build process และ design token ให้ชัดเจนก่อนเริ่มย้าย

## 3. Web portal กลาง (`nited2026`)

Repository: [narapeo96000/nited2026](https://github.com/narapeo96000/nited2026)

URL หน้าเว็บ: [ระบบนิเทศออนไลน์ จังหวัดนราธิวาส](https://narapeo96000.github.io/nited2026/)

Portal เป็น static GitHub Pages ที่รวมทางเข้าสู่ระบบตามสังกัด มีองค์ประกอบหลัก:

- Hero/คำอธิบายโครงการระดับจังหวัด
- สถิติรวมจากระบบที่เชื่อมต่อแล้ว
- การ์ดระบบนิเทศ 5 กลุ่ม
- badge `พร้อมใช้งาน` หรือ `รอเชื่อมต่อ`
- ลิงก์เข้าสู่ระบบเฉพาะสังกัดที่มี URL แล้ว
- จุดตั้งค่า `PORTAL_SYSTEMS` สำหรับเพิ่ม/เปลี่ยน URL ของระบบในอนาคต

โครงสร้าง config ใน `nited2026/index.html`:

```js
{
  key: 'private',
  title: 'นิเทศโรงเรียนเอกชนในระบบ',
  href: 'https://...',
  ready: true,
  // ใส่เมื่อระบบต้นทางมี action สถิติสาธารณะเท่านั้น
  stats: {
    url: 'https://script.google.com/macros/s/.../exec',
    action: 'getStatsPublic',
    map: d => ({ institutions: d.totalSchools, staff: d.staff, students: d.students, evaluations: d.totalEval })
  }
}
```

`map` แปลงผลลัพธ์ของแต่ละระบบเป็นรูปแบบกลาง 4 ค่า ค่าที่ไม่มีให้ละไว้ (Portal จะแสดง `—`) ถ้าระบบต้นทางล่ม Portal ใช้ค่าล่าสุดที่เคยโหลดได้ในเครื่องผู้ใช้พร้อมระบุเวลา และยอดรวมจะบอกจำนวนระบบที่ส่งข้อมูล ทดสอบด้วย `node tests/portal_test.cjs`

เมื่อระบบ ตชด./เทศบาลพร้อมใช้งาน ให้เพิ่ม URL จริงและตั้ง `ready: true` (ตชด./เทศบาลต้องเพิ่มรายการใน `PORTAL_SYSTEMS` ใหม่) หลังตรวจสิทธิ์, flow login, API และเจ้าของข้อมูลเรียบร้อยแล้ว ห้ามใส่ URL สมมติหรือ redirect ไปยังระบบอื่น

## 4. โครงสร้างไฟล์สำคัญ

| ไฟล์ | หน้าที่ |
|---|---|
| `nited2026/index.html` | Portal กลาง, การ์ดระบบ 5 กลุ่ม, สถิติรวม และลิงก์เข้าสู่ระบบ |
| `index.html` | shell ของเว็บ, stylesheet, third-party scripts, print/preview CSS และ script entry points |
| `app.js` | ค่าคงที่ข้อประเมิน, login, dashboard, state หลัก, `post()`, SweetAlert status, แผนที่, autosave, print preview |
| `tabs.js` | แบบฟอร์มการนิเทศ, `STATE`, `AREA_FORM_STATE`, การบันทึก/แก้ไข, upload panel, history, คู่มือออนไลน์ |
| `render.js` | `renderKeyvals()` สำหรับสร้างช่องข้อมูลทั่วไป |
| `apps-script/รหัส.js` | Apps Script backend, API router, Google Sheets/Drive/Gemini integration |
| `deploy.ps1` | syntax check, `clasp push`, สร้าง version และ redeploy deployment เดิม |
| `คู่มือการใช้งานระบบนิเทศออนไลน์.md` | คู่มือ Markdown ฉบับออนไลน์/ต้นฉบับเนื้อหา |
| `tests/` | contract tests และ in-memory test สำหรับ upload/โหมดนิเทศ/แบบฟอร์ม/print preview |
| `.clasp.json` | Apps Script project ID และ root directory (`apps-script`) |

## 5. สถานะโหมดการนิเทศปัจจุบัน

ปัจจุบันเปิดใช้งานเฉพาะ **นิเทศทั่วไป** เป็นค่าเริ่มต้นและบังคับการทำงาน ส่วน **นิเทศเต็มรูปแบบ** ถูกปิด/disabled ที่หน้า login และหน้าเริ่มนิเทศ

จุดที่เกี่ยวข้องเมื่อจะเปิดโหมดเต็มรูปแบบในอนาคต:

- `app.js`: `LOGIN_INSPECTION_MODE`, `INSPECTION_MODE`, `loginPickInspectionMode()`, `chooseInspectionMode()`, `applyInspectionModeUI()`
- `tests/general_only_mode_test.js`: contract ที่จะต้องปรับเมื่อ requirement เปลี่ยน
- `tabs.js`: `saveResult()` ปัจจุบันจะส่งผู้ใช้โหมด general ไปบันทึกผ่าน `AREA_EVALUATIONS`

อย่าเปิดปุ่มอย่างเดียวโดยไม่ตรวจ flow การบันทึกและสิทธิ์ เพราะโหมดเต็มรูปแบบใช้ `DATA_SCHOOL` ขณะที่นิเทศทั่วไปใช้ `AREA_EVALUATIONS`

## 6. Flow การทำงานหลัก

### 6.1 Login และเลือกโรงเรียน

1. `showLogin()` แสดง login, สถิติ public, ทำเนียบสถานศึกษา และลิงก์เอกสาร
2. `loadLoginData()` เรียก `getStatsPublic` และ `getSchoolListPublic`
3. ผู้ใช้ค้นหาโรงเรียนด้วยรหัส/ชื่อ/ที่อยู่/ตำบล/อำเภอ
4. `doLogin()` เรียก `login` และเก็บ `CURRENT_USER`
5. ถ้ามีโรงเรียนที่เลือกไว้ ระบบเปิด dashboard และโหลดโรงเรียนด้วย `getSchoolData`

### 6.2 นิเทศทั่วไป

1. `loadSchool()` ตั้ง `SELECTED`, reset state และเรียก `showAreaEvaluation()` เมื่อ mode เป็น `general`
2. `showAreaEvaluation()` เรียก `getAreaEvaluations(id)` เพื่อโหลดรายการล่าสุดหรือรายการที่กำลังแก้ไข
3. ฟอร์มเก็บข้อมูลใน `AREA_FORM_STATE`
4. คะแนนใช้ `2`, `1`, `0`, `N/A`; ข้อ 23–30 แสดงทุกโรงเรียนแต่ไม่บังคับตอบ
5. `saveAreaEvaluation()` เรียก `saveAreaEvaluation` หรือ `updateAreaEvaluation` ตาม `AREA_EDIT_ROW`
6. ประวัติสามารถกดแก้ไขย้อนหลังผ่าน `editAreaEvaluation(row)` และยกเลิกด้วย `cancelAreaEdit()`

### 6.3 นิเทศเต็มรูปแบบ (โครงสร้างเดิม/ปิดใช้งานชั่วคราว)

แบบเดิมแบ่งเป็น 7 แท็บ:

1. ข้อมูลพื้นฐาน
2. บริหารและระบบคุณภาพ
3. หลักสูตรและการจัดการเรียนรู้
4. วัดและประเมินผล/ผลผู้เรียน
5. ตรวจเยี่ยมชั้นเรียน
6. สะท้อนผลและแผนพัฒนา
7. ติดตามและสรุป

ข้อมูลเต็มรูปแบบใช้ `STATE` และบันทึกผ่าน `saveSchoolEvaluation` ลง `DATA_SCHOOL`

### 6.4 ไฟล์หลักฐาน

1. `showUploadsPanel()` สร้าง panel ตามโรงเรียนที่เลือก
2. `refreshFiles()` เรียก `getUploads` โดยไม่สร้างโฟลเดอร์ใหม่ในการอ่าน
3. `doUpload()` ตรวจนามสกุลและขนาดไฟล์, บีบอัดภาพที่เหมาะสม, แปลงเป็น base64 แล้วเรียก `uploadFile`
4. `deleteUpload()` เรียก `deleteUpload` พร้อม username และ school ID

รองรับ JPG/JPEG/PNG/PDF/DOC/DOCX/XLS/XLSX ขนาดไม่เกิน 8 MiB ต่อไฟล์

### 6.5 Preview และ Export PDF

`printReport()` เปิด preview แบบ modal ก่อนพิมพ์ ผู้ใช้เลือก checkbox ได้ 3 แบบ:

- รายงานแบบเต็มรูปแบบ: `tab-1` ถึง `tab-7`
- รายงานแบบนิเทศทั่วไป: `tab-area`
- ทั้งหมด: รวมทั้งสองชุด

`cloneReportPanel()` แปลง input/textarea/radio/คะแนนเป็นข้อความสำหรับพิมพ์ ตัดแผนที่ ปุ่มควบคุม และประวัติออกจากเอกสาร แล้วใช้ browser print dialog เลือก Save as PDF

## 7. แบบประเมินตามคู่มือ

โครงสร้างข้อประเมินใน `app.js`:

- `D1`: ด้านที่ 1 การบริหารและระบบคุณภาพ ข้อ 1–4
- `D2`: ด้านที่ 2 การนำหลักสูตรไปใช้ ข้อ 5–8
- `D3`: ด้านที่ 3 การจัดการเรียนรู้ ข้อ 9–14
- `D4`: ด้านที่ 4 การวัดและประเมินผล ข้อ 15–18
- `D5`: ด้านที่ 5 ผลที่เกิดขึ้นกับผู้เรียน ข้อ 19–22
- `D6`: ด้านที่ 6 การบริหารหลักสูตรสามัญควบคู่ศาสนาอิสลาม ข้อ 23–26
- `D7`: ด้านที่ 7 การเชื่อมโยงการเรียนรู้สามัญกับศาสนาอิสลาม ข้อ 27–30

ใน `tabs.js` มี `AREA_ITEMS` ซึ่งเป็นข้อความสำหรับแบบนิเทศทั่วไประดับพื้นที่ ต้องรักษาให้ตรงกับ `D4`–`D7` และคู่มือฉบับล่าสุดเมื่อมีการแก้ไข

## 8. โครงสร้างข้อมูล Google Sheets

Apps Script ใช้ Spreadsheet ID ที่กำหนดใน `apps-script/รหัส.js` และสร้าง header หากชีตยังไม่มี

### `ADDR_SCHOOL` (เริ่มข้อมูลแถว 2)

| คอลัมน์ | ความหมาย |
|---|---|
| A | รหัส |
| B | ชื่อโรงเรียน |
| C | ที่อยู่ |
| D | อำเภอ |
| E | ตำบล |
| F | โทรศัพท์ |
| G | รูปแบบ |
| H | ผู้บริหาร |
| I | จำนวนครู/บุคลากร |
| J | จำนวนนักเรียน |
| K | พิกัดแผนที่ |

การอ่านรายชื่อโรงเรียนต้องเริ่มที่ row 2 และข้ามแถวที่ไม่มีรหัส

### `DATA_SCHOOL`

เก็บผลนิเทศเต็มรูปแบบและรายละเอียด JSON โดยมีข้อมูลหลัก ได้แก่ timestamp, school ID, ชื่อโรงเรียน, รูปแบบ, คะแนนส่วนที่ 1–4, คะแนนรวม, ร้อยละ, ระดับ, รายละเอียด JSON, ผู้บันทึก และข้อมูลแก้ไขล่าสุด

### `AREA_EVALUATIONS`

เก็บแบบนิเทศทั่วไประดับพื้นที่แยกจาก `DATA_SCHOOL`

| คอลัมน์ | ความหมาย |
|---|---|
| A | Timestamp |
| B | ID โรงเรียน |
| C | ชื่อโรงเรียน |
| D | วันที่นิเทศ |
| E | ผู้นิเทศ |
| F | รายละเอียด JSON (`AREA_FORM_STATE`) |

### `USERS`

หัวตาราง: `Username`, `Password`, `ชื่อ-นามสกุล`, `เบอร์โทร`, `สถานะ`, `บทบาท`

สถานะที่ใช้ใน flow ปัจจุบันคือ `รออนุมัติ`, `ใช้งาน`, `ระงับ`; บทบาทหลักคือ `ผู้ใช้` และ `ผู้ดูแลระบบ`

### `logfile_opec`

ใช้สำรองข้อมูลก่อนแก้ไข/ลบ มีหัวตาราง `Timestamp`, `Action`, `Sheet`, `Row`, `Record ID`, `Actor`, `Before Data`

การแก้ไขหรือลบข้อมูลสำคัญต้องสำรองก่อนเสมอ หาก backup ไม่สำเร็จให้ยกเลิกการแก้ไข/ลบ

## 9. API contract

ทุก request เป็น `POST` ไปยัง Apps Script Web App ด้วย body รูปแบบ:

```json
{
  "action": "ชื่อ action",
  "payload": {},
  "token": "sessionToken ที่ได้จาก login"
}
```

ทุก action ต้องส่ง `token` ยกเว้น action สาธารณะ: `login`, `register`, สถิติ และทำเนียบสถานศึกษา สิทธิ์ของแต่ละ action กำหนดที่ `apiRoutes_()` ใน `apps-script/รหัส.js` และตรวจใน `apps-script/auth.js` ซึ่งต้องเหมือนกันทั้งสามระบบ เมื่อได้ `code: AUTH_REQUIRED` หน้าเว็บจะถามรหัสผ่านแล้วส่งคำขอเดิมซ้ำ

ชื่อผู้บันทึกมาจาก session เสมอ ค่า `supervisor`, `admin` และ `username` ที่หน้าเว็บส่งมาไม่มีผลต่อสิทธิ์ ขั้นตอนนำขึ้นใช้งานอยู่ใน [SECURITY_DEPLOY.md](SECURITY_DEPLOY.md)

| Action | ใช้ทำอะไร | payload หลัก |
|---|---|---|
| `login` | เข้าสู่ระบบ | `username`, `password` |
| `register` | สมัครผู้ใช้ | `username`, `password`, `fname`, `tel` |
| `getUsers` | รายชื่อผู้ใช้สำหรับ admin | - |
| `setUserStatus` | เปิด/ระงับผู้ใช้ (ผู้ดูแล) | `username`, `status` |
| `getSchoolList` / `getSchoolListPublic` | รายชื่อโรงเรียน | - |
| `getStatsSchool` / `getStatsPublic` | สถิติระบบ | - |
| `getSchoolData` | รายละเอียดโรงเรียน | school ID หรือ `{id}` |
| `getSchoolEvaluations` | ประวัติเต็มรูปแบบ | school ID |
| `saveSchoolEvaluation` | บันทึก/แก้ไขเต็มรูปแบบ | `schoolData`, `evalData`, `supervisor`, `editRow` |
| `getAreaEvaluations` | ประวัตินิเทศทั่วไป | school ID |
| `saveAreaEvaluation` | บันทึกนิเทศทั่วไป | `id`, `name`, `supervisor`, `details` |
| `updateAreaEvaluation` | แก้ไขนิเทศทั่วไป | เพิ่ม `editRow` |
| `saveSchoolPin` | บันทึกพิกัด | `id`, `coords` |
| `getUploads` | รายการไฟล์ | `schoolId` |
| `uploadFile` | อัปโหลดไฟล์ | `schoolId`, `filename`, `mime`, `data64` |
| `deleteUpload` | ลบไฟล์ (ผู้อัปโหลดหรือผู้ดูแล) | `id`, `schoolId` |
| `deleteSchoolEvaluation` | ลบผลเต็มรูปแบบ (ผู้ดูแล) | `row`, `id` |
| `chat` | ผู้ช่วย AI นิเทศก์ | ข้อความผู้ใช้ |

Frontend `post()` มี SweetAlert สถานะกำลังทำงานและ retry แบบ exponential backoff สูงสุด 3 ครั้ง

## 10. Google Drive และสิทธิ์

- ใช้ root folder ตาม `DRIVE_FOLDER_ID`
- สร้างโฟลเดอร์ย่อยด้วยรหัสโรงเรียนเมื่อมีการอัปโหลดครั้งแรก
- `getUploads()` เป็น read-only และไม่สร้างโฟลเดอร์
- `uploadFile()` ตรวจโรงเรียน, extension, MIME และขนาดไฟล์ทั้งก่อนและหลัง decode
- หาก Apps Script ยังไม่มี Drive scope จะคืน `code: DRIVE_AUTH_REQUIRED`
- ฟังก์ชัน `authorizeDriveAccess()` และ `verifyUploadAccess()` ใช้จาก Apps Script Editor เพื่อขอ/ตรวจสิทธิ์ ไม่ควรเปิดเป็นปุ่มสาธารณะในหน้าเว็บ

## 11. การพัฒนาร่วมกัน

ก่อนแก้ไข:

1. ตรวจว่าเป็นข้อมูลชุดใด: `DATA_SCHOOL` หรือ `AREA_EVALUATIONS`
2. ตรวจ payload ของ action ที่เกี่ยวข้องใน `doPost()` และ frontend caller
3. ตรวจว่าการแก้ไข/ลบต้อง backup ลง `logfile_opec`
4. อัปเดตคู่มือออนไลน์เมื่อมีการเปลี่ยน flow หรือหน้าจอ

หลังแก้ไข:

1. รัน syntax check: `node --check app.js`, `node --check tabs.js`, `node --check apps-script/รหัส.js`
2. รัน contract tests ใน `tests/`
3. รัน `git diff --check`
4. Commit ที่อธิบายผลกระทบชัดเจน
5. Push `main`
6. Merge/sync `gh-pages`
7. รัน `powershell -ExecutionPolicy Bypass -File .\deploy.ps1`
8. ตรวจ HTTP 200 ของ GitHub Pages และ Apps Script endpoint

คำสั่งตรวจชุดปัจจุบัน:

```powershell
node --check app.js
node --check tabs.js
node --check apps-script/รหัส.js
node tests/general_only_mode_test.js
node tests/area_sections_test.js
node tests/area_edit_test.js
node tests/print_preview_test.js
node tests/print_report_modes_test.js
node tests/upload_test.js
```

## 12. จุดเสี่ยงและงานที่ควรทำต่อ

### ความปลอดภัย

- session token, การตรวจสิทธิ์รายการ action และ hash รหัสผ่าน อยู่ใน branch `claude/api-security-auth` ของทั้งสามระบบ มีผลเมื่อ deploy ตาม [SECURITY_DEPLOY.md](SECURITY_DEPLOY.md)
- ห้ามใช้ `HtmlService` ใน `doGet()` ของระบบที่เป็น API และห้ามรับ token หรือรหัสผ่านผ่าน URL
- ชีตกลางและโฟลเดอร์หลักฐานต้องไม่แชร์แบบ "ทุกคนที่มีลิงก์"
- Gemini key ต้องอยู่ใน Script Properties เท่านั้น ห้ามใส่ใน frontend หรือ commit ลง Git

### ความถูกต้องของข้อมูล

- การเปลี่ยน header หรือคอลัมน์ของชีตต้องทำ migration และอัปเดตทั้ง frontend/backend
- JSON ใน `DATA_SCHOOL` และ `AREA_EVALUATIONS` ต้องมี backward compatibility เมื่อเพิ่ม field ใหม่
- ข้อ 23–30 แสดงทุกโรงเรียนแต่เป็น optional ตาม requirement ปัจจุบัน ห้ามเพิ่ม validation ที่บังคับคะแนนส่วนนี้โดยไม่เปลี่ยน requirement

### Platform roadmap

- แยก domain/module ของทั้ง 7 กลุ่มให้ชัดเจน โดย Portal เป็นชั้นรวมทางเข้า ไม่เป็นเจ้าของข้อมูลแทนระบบต้นทาง
- เชื่อม URL/API ของ ตชด. และเทศบาลตามลำดับ
- ทำ shared schema สำหรับ school identity, user, inspection cycle, attachment และ audit log
- กำหนด data contract กลางสำหรับสถิติที่ Portal อ่านได้ เช่น `totalSchools`, `totalEval`, `staff`, `students`, `updatedAt`
- เพิ่ม migration/version ของ schema แทนการเปลี่ยน header แบบเงียบ ๆ
- เพิ่ม automated integration test กับ Apps Script test project หรือ mock contract ที่ครอบคลุมทุก action
- เพิ่ม observability: request ID, audit event, error category และ deployment metadata

## 13. แหล่งอ้างอิงใน repository

- Portal: https://narapeo96000.github.io/nited2026/
- Repository Portal: https://github.com/narapeo96000/nited2026
- ระบบโรงเรียนเอกชน: https://narapeo96000.github.io/nitedopec2026/
- Google Sheet กลางโครงการ: https://docs.google.com/spreadsheets/d/1qk9eLhwKgPvh2fLwWNSthV4JKyDkJGqJojhLDus5460/edit?usp=sharing
- คู่มือออนไลน์: `คู่มือการใช้งานระบบนิเทศออนไลน์.md`
- Apps Script entry: `apps-script/รหัส.js`
- Deploy script: `deploy.ps1`
- Spreadsheet/Drive IDs: ดูค่าคงที่ต้นไฟล์ `apps-script/รหัส.js` และห้ามนำไปเผยแพร่ในเอกสารสาธารณะโดยไม่ประเมินความเสี่ยง
