import type { Observation } from '@fieldwise/engine';

/**
 * Storage abstraction. Single DynamoDB table "fieldwise" (PK, SK, ttl):
 *   PK=STATION#<id>   SK=OBS#<iso measurement time>   -> an Observation (TTL 14 days)
 *   PK=GROUND#<id>    SK=STN#<stationId>              -> link: this station is near this ground (+ metadata)
 *   PK=GROUND#<id>    SK=DEC#<iso>                    -> audit snapshot of the decision at ingest time (TTL 30 days)
 * Observations are keyed by MEASUREMENT time, so re-ingesting the same reading is an idempotent overwrite.
 */
export interface DecisionSnapshot {
  groundId: string; at: string; verdict: string; mean: number | null; lo: number | null; hi: number | null;
  nUsed: number; tau2: number; threshold: number; calibrated: boolean;
}
export interface Store {
  putObservations(obs: Observation[]): Promise<void>;
  linkStation(groundId: string, stationId: string): Promise<void>;
  stationsFor(groundId: string): Promise<string[]>;
  recentObservations(stationId: string, limit: number): Promise<Observation[]>; // newest first
  putDecision(s: DecisionSnapshot): Promise<void>;
  recentDecisions(groundId: string, limit: number): Promise<DecisionSnapshot[]>;
}

export class MemoryStore implements Store {
  obs = new Map<string, Observation>(); links = new Map<string, Set<string>>(); decisions: DecisionSnapshot[] = [];
  async putObservations(o: Observation[]) { for (const x of o) this.obs.set(`${x.stationId}|${x.timestamp}`, x); }
  async linkStation(g: string, s: string) { if (!this.links.has(g)) this.links.set(g, new Set()); this.links.get(g)!.add(s); }
  async stationsFor(g: string) { return [...(this.links.get(g) ?? [])]; }
  async recentObservations(id: string, limit: number) {
    return [...this.obs.values()].filter((o) => o.stationId === id).sort((a, b) => b.timestamp.localeCompare(a.timestamp)).slice(0, limit);
  }
  async putDecision(s: DecisionSnapshot) { this.decisions.push(s); }
  async recentDecisions(g: string, limit: number) { return this.decisions.filter((d) => d.groundId === g).sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit); }
}

const day = 86400;
export class DynamoStore implements Store {
  // doc client is injected so this file imports no AWS SDK at module load (keeps unit tests light)
  constructor(private doc: { send(cmd: any): Promise<any> }, private cmds: { Put: any; Query: any; BatchWrite: any }, private table: string, private sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))) {}
  private ttl(sec: number) { return Math.floor(Date.now() / 1000) + sec; }
  async putObservations(obs: Observation[]) {
    for (let i = 0; i < obs.length; i += 25) {
      const chunk = obs.slice(i, i + 25).map((o) => ({ PutRequest: { Item: { PK: `STATION#${o.stationId}`, SK: `OBS#${o.timestamp}`, ttl: this.ttl(14 * day), ...o } } }));
      let pending: any[] = chunk;
      for (let attempt = 0; pending.length; attempt++) {
        const r = await this.doc.send(new this.cmds.BatchWrite({ RequestItems: { [this.table]: pending } }));
        pending = r?.UnprocessedItems?.[this.table] ?? [];
        if (pending.length) {
          if (attempt >= 6) throw new Error(`DynamoDB left ${pending.length} item(s) unprocessed after retries`);
          await this.sleep(100 * 2 ** attempt); // throttled: back off, then resend only what was not written
        }
      }
    }
  }
  async linkStation(g: string, s: string) {
    await this.doc.send(new this.cmds.Put({ TableName: this.table, Item: { PK: `GROUND#${g}`, SK: `STN#${s}`, stationId: s } }));
  }
  async stationsFor(g: string) {
    const r = await this.doc.send(new this.cmds.Query({ TableName: this.table, KeyConditionExpression: 'PK = :p AND begins_with(SK, :s)', ExpressionAttributeValues: { ':p': `GROUND#${g}`, ':s': 'STN#' } }));
    return (r.Items ?? []).map((i: any) => i.stationId as string);
  }
  async recentObservations(id: string, limit: number) {
    const r = await this.doc.send(new this.cmds.Query({ TableName: this.table, KeyConditionExpression: 'PK = :p AND begins_with(SK, :s)', ExpressionAttributeValues: { ':p': `STATION#${id}`, ':s': 'OBS#' }, ScanIndexForward: false, Limit: limit }));
    return (r.Items ?? []).map(({ PK, SK, ttl, ...o }: any) => o as Observation);
  }
  async putDecision(s: DecisionSnapshot) {
    await this.doc.send(new this.cmds.Put({ TableName: this.table, Item: { PK: `GROUND#${s.groundId}`, SK: `DEC#${s.at}`, ttl: this.ttl(30 * day), ...s } }));
  }
  async recentDecisions(g: string, limit: number) {
    const r = await this.doc.send(new this.cmds.Query({ TableName: this.table, KeyConditionExpression: 'PK = :p AND begins_with(SK, :s)', ExpressionAttributeValues: { ':p': `GROUND#${g}`, ':s': 'DEC#' }, ScanIndexForward: false, Limit: limit }));
    return (r.Items ?? []).map(({ PK, SK, ttl, ...d }: any) => d as DecisionSnapshot);
  }
}
