import { DurableObject } from "cloudflare:workers";

/** Bytes that went through all of one user's endpoints on one UTC day. */
export type Usage = { day: string; count: number; limit: number };

export const today = () => new Date().toISOString().slice(0, 10);

/** One instance per user: adds up the traffic their endpoints report. */
export class Account extends DurableObject<{ DAILY_TRAFFIC: number }> {
  private used = { day: "", count: 0 };

  constructor(ctx: DurableObjectState, env: { DAILY_TRAFFIC: number }) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.used = (await ctx.storage.get<{ day: string; count: number }>("used")) ?? this.used;
    });
  }

  /** Zero only asks for the total. */
  add(bytes: number): Usage {
    const day = today();
    if (this.used.day !== day) this.used = { day, count: 0 };
    if (bytes > 0) {
      this.used.count += bytes;
      void this.ctx.storage.put("used", this.used);
    }
    return { ...this.used, limit: Number(this.env.DAILY_TRAFFIC) };
  }
}
