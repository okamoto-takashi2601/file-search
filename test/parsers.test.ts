import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseEml, emlDoc } from '../ui/eml.ts';
import { parseSmo } from '../ui/smo.ts';

const buf = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

test('eml: RFC2047 subject, quoted-printable body, attachment name', () => {
  const raw = [
    `Subject: =?UTF-8?B?${b64('見積のご連絡')}?=`,
    'From: A <a@example.com>',
    'To: b@example.com',
    'Date: Mon, 1 Jan 2026 09:00:00 +0900',
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="XX"',
    '',
    '--XX',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: quoted-printable',
    '',
    '=E3=81=93=E3=82=93=E3=81=AB=E3=81=A1=E3=81=AF',
    '--XX',
    'Content-Type: application/pdf; name="plan.pdf"',
    'Content-Disposition: attachment; filename="plan.pdf"',
    'Content-Transfer-Encoding: base64',
    '',
    b64('%PDF-1.4 dummy'),
    '--XX--',
    '',
  ].join('\r\n');
  const e = parseEml(buf(raw));
  assert.equal(e.subject, '見積のご連絡');
  assert.equal(e.from, 'A <a@example.com>');
  assert.equal(e.text.trim(), 'こんにちは');
  assert.deepEqual(e.atts.map((a) => a.name), ['plan.pdf']);
});

test('eml: rendered document blocks remote content and escapes html in headers', () => {
  const e = parseEml(buf('Subject: <b>x</b>\r\nContent-Type: text/plain\r\n\r\nbody'));
  const doc = emlDoc(e, 'Attachments');
  assert.match(doc, /default-src 'none'/);
  assert.ok(!doc.includes('<b>x</b>'));
});

test('smo: line and full circle', () => {
  const s = parseSmo(['2', '1 0 0 10 0', '2 5 0 5 0 0 0 5', ''].join('\n'));
  assert.ok(s);
  assert.equal(s!.lines.length, 2);
  assert.equal(s!.lines[0].pts.length, 2);
  assert.ok(s!.lines[1].pts.length > 6);
});

test('smo: rejects non-smo text', () => {
  assert.equal(parseSmo('hello'), null);
  assert.equal(parseSmo(''), null);
});
