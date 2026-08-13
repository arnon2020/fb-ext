# Commander Agent: แบบระบบสั่งงาน FB Control

สถานะเอกสาร: design proposal หลัง Phase 1  
ขอบเขต: ออกแบบ agent ที่สั่งงาน extension ผ่าน JSON-RPC โดยไม่เปลี่ยน transport ที่มีอยู่

## Commander Agent คืออะไร

Commander Agent คือ process ที่รับเป้าหมายจากผู้ใช้ วางแผน แล้วเรียกคำสั่งของ FB Control เหมือนผู้ใช้กำลังกดอ่านหรือพิมพ์ตอบใน Facebook/Messenger เอง ตัว agent ไม่อ่าน DOM โดยตรง ไม่ถือ cookie และไม่เรียก Facebook API แต่สั่งผ่าน contract ของ bridge เท่านั้น

คำว่า “เหมือนผู้ใช้” ในที่นี้หมายถึงการเลือก action และส่งคำสั่ง ไม่ได้แปลว่า agent มีสิทธิ์ทำทุกอย่างแทนผู้ใช้ คำสั่งอ่านกับคำสั่งเขียนต้องผ่าน policy คนละระดับ โดยเฉพาะ `send_reply` ซึ่งก่อผลกับบุคคลภายนอก

หลัง Task 1 extension มี method ที่ implement แล้วแปดรายการ:

- `open_facebook` เปิด Facebook tab ใหม่และรอ page/content script พร้อม
- `open_messenger` เปิด Messenger tab ใหม่และรอ page/content script พร้อม
- `read_feed` อ่านโพสต์ที่ render อยู่ใน Facebook tab
- `list_chats` แสดงบทสนทนาที่มองเห็นอยู่ใน Messenger
- `list_contacts` คืนรายชื่อที่มองเห็นในรูป `{id,name}`
- `open_chat` เปิดบทสนทนาด้วย `chat_id` หรือ `chat_name` อย่างใดอย่างหนึ่ง แล้วคืน `chat:{id,name}`
- `read_chat` อ่านข้อความที่ render อยู่ในบทสนทนา
- `send_reply` กรอกและส่งข้อความผ่าน UI ของ Messenger

ทุก method เตรียม tab ให้อัตโนมัติ ถ้ายังไม่มี Facebook/Messenger tab ระบบจะเปิด URL ที่กำหนด รอ tab โหลด แล้วรอ content script ตอบ ping ก่อนยิง action จริง ส่วน `open_facebook` กับ `open_messenger` ตั้งใจเปิด tab ใหม่ทุกครั้ง

contract เหล่านี้ผ่าน unit test และ deterministic Chrome fixture smoke แล้ว แต่ยังไม่ถือว่า live-verified กับบัญชี Facebook/Messenger จริง Selector, login state และ UI production ยังอาจทำให้คำสั่งล้มเหลว ฟังก์ชันอย่างค้นหา contact directory ทั้งบัญชี ตั้งเวลาติดตาม หรือ auto-reply ยังไม่ใช่ method ของ extension ถ้า Commander ต้องใช้ ต้องเพิ่ม capability และ live verification ใน phase ถัดไปก่อน

## สถาปัตยกรรมที่แนะนำ

มีตำแหน่งวาง runtime ที่เป็นไปได้สองแบบ

### ทางเลือก A: local process แยกจาก bridge

Commander รันเป็น process ของตัวเอง เชื่อม AI endpoint ของ bridge ที่ `ws://127.0.0.1:19850/` แล้วส่ง JSON-RPC เหมือน client ทั่วไป

ข้อดีคือแยก lifecycle, dependency และสิทธิ์ออกจาก bridge ชัดเจน agent พังแล้ว bridge กับ extension ยังทำงานต่อได้ อัปเกรด model/runtime ได้โดยไม่แตะ transport และทดสอบ policy ของ agent แบบ isolated ได้ง่าย

ข้อเสียคือมี process เพิ่มอีกหนึ่งตัว ต้องมี supervisor, config และ identity ของ client เอง

### ทางเลือก B: bridge plugin

ฝัง Commander เข้าไปใน process `bridge/server.js` หรือโหลดเป็น plugin ตอน bridge เริ่มทำงาน วิธีนี้ลดจำนวน process และเรียก routing ภายในได้ตรงกว่า

แต่ boundary จะปนกันทันที bridge ซึ่งควรเป็น transport ขนาดเล็กจะต้องถือ model credentials, scheduler, conversation state และ approval state ด้วย ถ้า agent loop ค้างหรือ memory โต bridge ก็เสีย health ไปพร้อมกัน การ rollback ก็ต้อง rollback transport กับ orchestration เป็นชุดเดียว

### ข้อสรุป

เลือก **local process แยกจาก bridge** เป็น architecture หลัก ให้ bridge คงหน้าที่ transport/correlation และให้ Commander ถือ planning, policy, schedule, audit และ model integration

bridge plugin ใช้ได้เฉพาะ adapter บาง ๆ เช่น event hook หรือ metrics exporter ห้ามฝัง reasoning loop หรือ credential ของ model ลงไป

```text
Trust boundary: user / operator
        |
        | goal, approval, schedule
        v
+-----------------------+
| Commander Agent       |  local process
| planner + policy      |
| state + audit         |
+-----------+-----------+
            | JSON-RPC over originless loopback WebSocket
            v
+-----------------------+
| bridge/server.js      |  127.0.0.1:19850
| route + correlate     |
+-----------+-----------+
            | WebSocket inside local native host
            v
+-----------------------+       OS process boundary
| Native Messaging host | <--------------------------+
+-----------+-----------+                            |
            | length-prefixed Native Messaging       | Chrome boundary
            v                                         |
+-----------------------+                             |
| MV3 service worker    |                             |
| dispatch + tab select |                             |
+-----------+-----------+                             |
            | chrome.tabs.sendMessage                 |
            v                                         |
+-----------------------+                             |
| content scripts       | Facebook / Messenger tabs  |
+-----------+-----------+                             |
            | controlled DOM read/write               |
            v                                         |
       visible page UI --------------------------------+
```

## เส้นทางคำสั่ง JSON-RPC

ตัวอย่างเมื่อ Commander ต้องอ่านบทสนทนา:

1. Commander สร้าง request เช่น `{"jsonrpc":"2.0","id":"cmd-104","method":"read_chat","params":{"chat_id":"123","limit":50}}`
2. bridge เปลี่ยน `id` เป็น bridge-local correlation ID แล้วส่งต่อไปยัง native host
3. native host แปลงระหว่าง WebSocket frame กับ Native Messaging frame โดยไม่ตีความ business command
4. service worker ตรวจ method แล้วหา Messenger tab ที่ตรงเงื่อนไข
5. service worker ส่ง action ไปยัง `messenger-content.js`
6. content script อ่าน DOM ที่ render อยู่และส่ง result ย้อนกลับเส้นทางเดิม
7. bridge คืน `id` เดิมของ Commander เพื่อให้จับคู่ request ได้

Commander ต้องถือว่า result เป็น snapshot ของ UI ไม่ใช่ข้อมูลจาก server ของ Facebook ถ้า auto-open แล้ว page โหลดไม่จบ, ยังไม่ได้ login, content script ไม่พร้อม หรือ browser timeout ต้องหยุด action ที่พึ่งพาข้อมูลนั้น ห้ามเดาค่าต่อเอง

## Trust boundaries, identity และ authentication

ระบบมี boundary หลักสามชั้น

1. **ผู้ใช้ ↔ Commander:** ผู้ใช้เป็นคนให้เป้าหมาย อนุมัติคำสั่งเขียน และยกเลิก schedule
2. **Commander ↔ bridge:** ตอนนี้ bridge รับเฉพาะ originless loopback client แต่ยังไม่มี client authentication นั่นหมายความว่า process อื่นในเครื่องเดียวกันอาจเชื่อม endpoint ได้
3. **Chrome ↔ native host:** native-host manifest อนุญาตเฉพาะ extension origin `chrome-extension://bbfgcblmbpkmgpihncnajcpbdnpejpfd/` และ service worker เรียก host ชื่อ `com.fb_control.bridge`

ก่อนเปิดให้ Commander ทำงานอัตโนมัติ ควรเพิ่ม session authentication ระหว่าง Commander กับ bridge เป็นอย่างน้อย เช่น random token ที่สร้างตอน bridge start เก็บในไฟล์ permission `0600` และส่งใน handshake แรก Token ต้อง rotate เมื่อ restart และห้ามเขียนลง log

Identity ของ action ต้องประกอบด้วย `commander_instance_id`, `run_id`, `request_id`, ผู้อนุมัติ และ policy version เพื่อ audit ย้อนหลังได้ การใช้ model name อย่างเดียวไม่ถือเป็น identity

## Lifecycle และ state

Commander ควรมี state machine ชัดเจน:

```text
STOPPED -> STARTING -> WAITING_FOR_BRIDGE -> READY
READY -> PLANNING -> AWAITING_APPROVAL -> EXECUTING -> VERIFYING -> READY
READY/EXECUTING -> DEGRADED -> RECOVERING -> READY
any state -> STOPPING -> STOPPED
```

ตอนเริ่ม process ให้ตรวจ `GET /health` ก่อน ถ้า `extensionConnected:false` ให้รอด้วย bounded exponential backoff และแสดงสาเหตุ ห้ามวนเรียกคำสั่งธุรกิจระหว่าง transport ยังไม่พร้อม

State ที่ต้อง persist มี schedule, approval record, idempotency key, last verified cursor และ audit index ส่วน chain-of-thought ไม่ควร persist เก็บเฉพาะ plan ที่ย่อแล้ว เหตุผลของ policy decision และหลักฐาน verification ก็พอ

ถ้า Commander restart ระหว่างคำสั่งเขียน ให้ถือผลเป็น `UNKNOWN` จนกว่าจะตรวจ UI ซ้ำ ห้าม resend `send_reply` อัตโนมัติ เพราะอาจส่งซ้ำ

## Autonomous feature loop

Commander สามารถช่วยพัฒนา capability ใหม่ได้ แต่ loop ต้องแยกจาก loop ที่ใช้งานบัญชีจริง:

```text
THINK -> IMPLEMENT -> DEPLOY -> TEST -> VERIFY -> ACCEPT
                         |         |
                         +-> FAIL -+-> ROLLBACK -> DIAGNOSE -> THINK
```

### 1. Think

นิยาม user story, method contract, permission ที่ต้องใช้, failure modes และผลกระทบกับบัญชี ระบุด้วยว่า test ไหนพิสูจน์ behavior ได้จริง ถ้า requirement ยังคลุมเครือหรือแตะคำสั่งเขียน ให้หยุดรอ human decision

### 2. Implement

แก้เฉพาะ branch/worktree ของงาน เพิ่ม unit test, integration test และ fixture โดยไม่ใช้ข้อมูลบัญชีจริง ห้าม Commander แก้ production branch ตรง ๆ

### 3. Deploy

build และโหลด extension ใน isolated Chrome profile พร้อม bridge/native-host test registration ห้าม deploy เข้า Chrome profile ที่ผู้ใช้ใช้งานประจำก่อน verification gate ผ่าน

### 4. Test

รัน `npm run check` ก่อน แล้วรัน smoke ที่ตรงกับ transport เช่น `npm run smoke:native` คำสั่งเขียนแบบ automated/live test ส่งได้เฉพาะ self-chat identity ของเจ้าของบัญชีที่ pin ไว้ใน config และตรวจสอบด้วยค่าระบุตัวตนแบบ exact match เท่านั้น ค่า identity ใน config ต้องมี integrity protection เช่น signature หรือ MAC ที่ผูกกับ test profile ห้ามเลือกเป้าหมายจาก display name อย่างเดียว

ถ้า identity หาย, verify ไม่ได้ หรือ match ได้มากกว่าหนึ่ง conversation ให้ fail closed ก่อนเรียก `send_reply` ทุกครั้ง Payload ทดสอบต้องมี nonce ที่ไม่ซ้ำและบันทึกไว้ใน run audit หลังส่งต้องอ่าน self chat เดิมกลับมาแล้วพบ nonce เดียวกันจึงถือว่าผ่าน ห้ามใช้ contact, group chat หรือ conversation ของบุคคลอื่นเป็น live test target ไม่ว่ามี approval แบบทั่วไปหรือไม่

### 5. Verify

gate ต้อง fail closed:

- test process exit code เป็นศูนย์
- `/health` แสดง `extensionConnected:true`
- JSON-RPC response รักษา request ID และได้ result/error ที่คาด
- ถ้าเป็น write action ต้องเห็นผลใน UI และตรวจว่าไม่เกิด duplicate
- live write test ต้องยืนยัน exact self-chat identity ก่อนส่ง และพบ unique nonce ใน self chat เดิมหลังส่ง
- ไม่มี extension error, orphan native host หรือ policy/test registration ค้าง

### 6. Accept หรือ rollback

ถ้าผ่านทุก gate จึงสร้าง commit/PR เพื่อให้คน review ถ้าไม่ผ่าน ให้คืน test deployment ไปยัง commit ก่อนหน้าและเก็บ artifact สำหรับวิเคราะห์ การ rollback production ต้อง rollback Commander capability ก่อนเสมอ ส่วน transport Phase 1 ควรเปลี่ยนเฉพาะเมื่อหลักฐานชี้ว่า transport เป็นต้นเหตุ

## Safety matrix

| กลุ่ม | ตัวอย่าง | ค่าเริ่มต้น | Human approval | Rate limit | Audit |
|---|---|---|---|---|---|
| Read-only | `read_feed`, `list_chats`, `read_chat` | อนุญาตเมื่อ user เปิด session | ครั้งแรกต่อ scope หรือเมื่อ scope เปลี่ยน | จำกัด polling และใช้ backoff | request, params ที่ตัดข้อมูลอ่อนไหว, count, error |
| Write | `send_reply` | ปิดไว้ | ทุกข้อความก่อนส่ง จนกว่าจะมี policy เฉพาะคู่สนทนา | ต่อคู่สนทนาและต่อชั่วโมง | ข้อความ hash, ผู้อนุมัติ, UI verification, timestamp |
| Scheduled write | follow-up ที่ถึงเวลา | ปิดไว้ | อนุมัติทั้งข้อความและเวลาล่วงหน้า ถ้าแก้ข้อความต้องอนุมัติใหม่ | quota รายวัน + quiet hours | schedule version, trigger, approval, result |
| Autonomous reply | auto-reply ตาม rule | ห้ามใน phase แรก | ต้องเปิดเป็นราย conversation/rule พร้อมวันหมดอายุ | ต่ำกว่าคนใช้งานปกติ + circuit breaker | input classification, rule ID, output, override |
| Development/deploy | เพิ่ม method หรือ reload extension | isolated profile เท่านั้น | review ก่อน merge/deploy | จำกัดรอบ deploy | diff, commit, test artifacts, rollback target |

กฎร่วมทุกกลุ่ม: ห้ามส่งเมื่อ input ไม่ครบ, transport degraded, target conversation ไม่ชัด หรือ verification tool ใช้ไม่ได้ ปุ่มหยุดฉุกเฉินต้องยกเลิก schedule, ปิด write queue และ disconnect Commander ได้โดยไม่ต้องหยุด bridge

กฎสำหรับการทดสอบเข้มกว่าการใช้งานปกติ: automated/live `send_reply` test ห้ามส่งหา contact โดยเด็ดขาด อนุญาตเฉพาะ self chat ที่ผูกกับ test profile ด้วย exact identity และ integrity-protected config เท่านั้น ถ้าพิสูจน์ identity หรืออ่าน nonce กลับจาก self chat เดิมไม่ได้ ผลต้องเป็น failure ไม่ใช่ warning

## Use cases และขอบเขตจริง

### รายชื่อผู้ติดต่อ

Commander เรียก `list_contacts` ได้แล้ว ผลลัพธ์เป็น array ที่มีเฉพาะ `{id,name}` จาก conversation rows ที่มองเห็นอยู่ ถ้ายังไม่มี Messenger tab ระบบจะเปิดให้เอง แต่ contract นี้ไม่ใช่ contact directory ทั้งบัญชี และยังค้นหา contact ที่ไม่อยู่ในรายการแชตไม่ได้

Commander ควรใช้ `id` เป็น identity หลัก ส่วน `name` ใช้แสดงผลหรือช่วยเลือกเท่านั้น ถ้าชื่อซ้ำต้องขอให้ผู้ใช้เลือกจาก ID ห้ามเดาว่าเป็นคนเดียวกัน

### เปิดแชต

`open_chat` implement แล้ว รับ `chat_id` หรือ `chat_name` อย่างใดอย่างหนึ่ง ถ้าสำเร็จจะคืน `{success:true,chat:{id,name},url}` ชื่อ match แบบไม่สนตัวพิมพ์ แต่ต้องตรงทั้งชื่อ ถ้าไม่พบหรือพบชื่อซ้ำจะ fail แทนการเลือกเอง

Commander ควรเรียก `list_contacts` ก่อน แล้วใช้ `chat_id` เมื่อทำได้ ถ้ายังไม่มี Messenger tab ระบบจะ auto-open และรอ content script พร้อมก่อนหา conversation แต่ยังเปิดได้เฉพาะ conversation ที่ UI render/mองเห็นอยู่

### อ่านแชต

ใช้ `read_chat` ได้กับข้อความที่ render อยู่ใน UI ผลลัพธ์ไม่รับประกันว่าเป็นประวัติทั้งหมด Commander ต้องบอกขอบเขตนี้เวลาสรุปและห้ามตีความว่าไม่มีข้อความเก่ากว่า

### Auto-reply

สร้างเป็น policy layer บน Commander ไม่ใช่ method ใหม่ใน bridge ขั้นแรกควรเป็น “draft อัตโนมัติ แต่คนกดยืนยัน” เมื่อมี audit, allowlist, rate limit, quiet hours และ test conversation ครบแล้ว ค่อยพิจารณา auto-send แบบจำกัด scope

### Scheduled follow-ups

Scheduler อยู่ใน Commander process เก็บเวลา timezone, conversation ID, draft, approval และ idempotency key พอถึงเวลาให้ re-read chat ก่อน ถ้าบริบทเปลี่ยนหรือมีข้อความตอบมาแล้ว ให้ยกเลิก/ขออนุมัติใหม่ ไม่ควรตั้ง timer ไว้ใน MV3 service worker หรือ bridge

## Failure และ recovery

| Failure | Detection | Recovery |
|---|---|---|
| bridge ไม่ทำงาน | health connect ไม่ได้ | backoff, แจ้ง operator, ไม่รับ write job |
| extension/native host หลุด | health 503 หรือ JSON-RPC `-32000` | รอ Phase 1 reconnect ถ้า timeout ให้หยุด queue |
| auto-open แล้ว page โหลดไม่จบ | `-32002` พร้อม detail เรื่อง tab load timeout/closed | ตรวจ network/browser state แล้ว retry read แบบ bounded ห้าม retry write อัตโนมัติ |
| ยังไม่ได้ login หรือ content script ไม่พร้อม | `-32002` พร้อม detail เรื่อง content readiness | ขอผู้ใช้ login/ตรวจหน้าเว็บ แล้ว retry read ครั้งเดียว |
| conversation ไม่อยู่ใน UI หรือชื่อซ้ำ | `open_chat` error `-32013` | เรียก `list_contacts` ใหม่ ใช้ exact `chat_id` หรือขอผู้ใช้เลือก |
| browser request timeout | `-32003` | mark UNKNOWN และห้าม retry write อัตโนมัติ |
| Commander crash หลังส่งข้อความ | audit มี SENT แต่ไม่มี VERIFIED | re-read UI, ตรวจ duplicate, ส่งต่อให้คนตัดสิน |
| rate limit/circuit breaker ทำงาน | policy event | pause scope นั้นจนถึง reset หรือ human override |

Recovery ทุกแบบต้อง bounded ไม่มี infinite retry และต้องรักษา original request ID/idempotency key ไว้

## Observability

ควรมี structured event อย่างน้อย `commander.plan.created`, `approval.requested`, `rpc.sent`, `rpc.completed`, `verification.passed`, `verification.failed`, `rollback.started` และ `circuit.opened`

Metrics หลักคือ bridge readiness, RPC latency/error แยกตาม method, queue depth, approval wait time, write attempts, duplicate-prevention events และ reconnect count Log ต้อง redact เนื้อหา chat ตามค่าเริ่มต้น โดยเก็บ content hash กับ metadata แทน ถ้าต้อง debug payload จริง ให้เปิด diagnostic window ชั่วคราวพร้อม consent และ retention limit

Trace หนึ่งเส้นต้องตามได้จาก `run_id` → Commander request ID → bridge correlation → extension response แต่ไม่ควรเปิดเผย bridge-local ID เป็น API contract

## แผนส่งมอบ

### Phase A: Read-only Commander

ทำ local process, bridge client, health gate, authentication และ audit ครอบคำสั่ง read/navigation ที่มีแล้ว: `open_facebook`, `open_messenger`, `read_feed`, `list_chats`, `list_contacts`, `open_chat` และ `read_chat` ไม่มี scheduler และไม่มี write

### Phase B: Human-approved write

เพิ่ม draft/approval UI, `send_reply`, idempotency record, test-conversation allowlist และ verification หลังส่ง ทุกข้อความต้องอนุมัติ

### Phase C: Scheduling

เพิ่ม durable scheduler, timezone, quiet hours, cancel/reschedule และ re-read-before-send ยังไม่มี auto-reply เต็มรูปแบบ

### Phase D: Scoped automation

เพิ่ม rule-based auto-reply แบบ allowlist, expiry, rate limit และ circuit breaker เปิดใช้เป็นราย conversation หลังมี production telemetry เพียงพอ

### Phase E: Development loop

เพิ่ม autonomous think→implement→deploy→test ใน isolated worktree/profile มี PR gate และ rollback automation แยก credential กับ runtime จาก Commander ที่ใช้งานบัญชีจริง

## Open decisions

- รูปแบบ session authentication ระหว่าง Commander กับ bridge และวิธี rotate secret
- schema ของ approval record กับ audit retention
- UI สำหรับ review draft, emergency stop และดู schedule
- contact identity model เมื่อชื่อซ้ำหรือ conversation ID เปลี่ยน
- semantics ของ idempotency สำหรับ `send_reply` เพราะ UI ไม่มี server message ID ที่เชื่อถือได้
- test conversation และบัญชี sandbox ที่อนุญาตให้ smoke write ได้
- packaging/supervision ของ Commander process บน Linux, macOS และ Windows
- model provider, credential storage, cost ceiling และ behavior เมื่อ model unavailable
- เกณฑ์เปิด auto-send จาก Phase C ไป Phase D
- contract ของ method ใหม่ เช่น `search_contacts` และ `get_unread` ซึ่งยังไม่มีใน extension
- เกณฑ์ live verification ของ `open_facebook`, `open_messenger`, `list_contacts` และ `open_chat` กับบัญชีจริง โดยไม่ใช้ contact เป็น write-test target

การตัดสินใจพวกนี้ต้องเสร็จก่อน Commander ได้สิทธิ์เขียนแบบอัตโนมัติ ส่วน read-only prototype เริ่มได้ทันทีบน transport Native Messaging ของ Phase 1
