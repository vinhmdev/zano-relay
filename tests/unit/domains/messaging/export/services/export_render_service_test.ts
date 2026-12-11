import { test } from "node:test";
import assert from "node:assert/strict";
import type { MessageTranscriptRow as ExportRow } from "../../../../../../src/domains/messaging/messages/index.ts";
import { ExportRenderService } from "../../../../../../src/domains/messaging/export/services/export_render_service.ts";

const { renderExport } = ExportRenderService;

test("CSV export: UTF-8 BOM and formula-looking cells neutralised (QA D5)", () => {
  const row: ExportRow = {
    id: 1, msg_id: "m1", sent_at: Date.UTC(2026, 11, 1), sender_zalo_uid: "u1", sender_name: "@admin", is_self: 0, kind: "text",
    msg_type: "webchat", content_text: '=HYPERLINK("http://x","bấm")', quote_text: "-5", is_undone: 0, attachments: null, reactions: null,
  };
  const csv = renderExport({}, [row, { ...row, id: 2, msg_id: "m2", sender_name: "Đạt", content_text: "+1 đồng ý", quote_text: "\tx" }], "csv");
  assert.ok(csv.startsWith("\uFEFFid,msg_id,"), "BOM so Excel reads UTF-8");
  const lines = csv.slice(1).trimEnd().split("\n");
  assert.equal(lines[1], `1,m1,2026-12-01T00:00:00.000Z,u1,'@admin,0,text,"'=HYPERLINK(""http://x"",""bấm"")",'-5,0,,`);
  assert.equal(lines[2], "2,m2,2026-12-01T00:00:00.000Z,u1,Đạt,0,text,'+1 đồng ý,'\tx,0,,");
});
