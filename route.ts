import { NextResponse } from "next/server";
import { withTransaction, logAudit } from "@/lib/db";
import { getSession } from "@/lib/auth";

// Admin: set the order of students in a batch (1st, 2nd, 3rd ...).
// Every list in the portal (credentials, marks, attendance, fees, reports)
// is sorted by seat_number, so the new order is saved by handing the batch's
// existing seat numbers out again in the order given. No other data changes.
export async function POST(req: Request) {
  const session = await getSession();
  if (!session || session.role !== "admin") return NextResponse.json({ error: "Admin access only." }, { status: 403 });

  const { batchId, order } = await req.json();
  if (!batchId || !Array.isArray(order)) return NextResponse.json({ error: "batchId and order are required." }, { status: 400 });

  const count = await withTransaction(async (client) => {
    const res = await client.query(
      "SELECT id, seat_number FROM student_roster WHERE batch_id = $1 ORDER BY seat_number FOR UPDATE",
      [batchId]
    );
    const current: { id: string; seat_number: number }[] = res.rows;
    if (current.length === 0) return 0;
    const inBatch = new Set(current.map((r) => r.id));

    // Use the order given; ignore ids no longer in the batch (e.g. just deleted)
    // and keep anyone missing from the list (e.g. just added) at the end.
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const id of order) {
      if (typeof id === "string" && inBatch.has(id) && !seen.has(id)) { seen.add(id); ids.push(id); }
    }
    for (const r of current) if (!seen.has(r.id)) ids.push(r.id);

    const seats = current.map((r) => r.seat_number); // already ascending
    // Seat numbers are unique, so park them on negative numbers first to avoid clashes.
    await client.query("UPDATE student_roster SET seat_number = -seat_number WHERE batch_id = $1", [batchId]);
    await client.query(
      `UPDATE student_roster s SET seat_number = v.seat
       FROM unnest($1::uuid[], $2::int[]) AS v(id, seat)
       WHERE s.id = v.id`,
      [ids, seats]
    );
    return ids.length;
  });

  await logAudit(session.id, session.name, "student_roster", null, `Changed the order of ${count} students in a batch`);
  return NextResponse.json({ ok: true });
}
