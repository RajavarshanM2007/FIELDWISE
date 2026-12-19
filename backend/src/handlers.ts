/** Lambda entrypoints. Thin wiring only; logic lives in service.ts / api.ts so it is unit-testable. */
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { BatchWriteCommand, DynamoDBDocumentClient, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { makeApi } from './api';
import { log } from './log';
import { OpenAQ } from './openaq';
import { ingest, ingestFailed } from './service';
import type { GroundConfig } from './service';
import { DynamoStore } from './store';

const doc = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
const store = new DynamoStore(doc, { Put: PutCommand, Query: QueryCommand, BatchWrite: BatchWriteCommand }, process.env.TABLE_NAME as string);
const grounds: GroundConfig[] = JSON.parse(process.env.GROUNDS_JSON ?? '[]');

export const api = makeApi(store, grounds);

let cachedKey: string | undefined;
async function apiKey(): Promise<string> {
  if (cachedKey) return cachedKey;
  const r = await new SSMClient({}).send(new GetParameterCommand({ Name: process.env.OPENAQ_KEY_PARAM as string, WithDecryption: true }));
  if (!r.Parameter?.Value) throw new Error('OpenAQ key parameter is empty');
  return (cachedKey = r.Parameter.Value); // the key lives only in this variable: it is never logged, returned or stored in DynamoDB
}

/**
 * EventBridge-scheduled. Logs one structured line per run. If EVERY ground fails the handler throws, which counts as a Lambda
 * error (CloudWatch alarm + one EventBridge retry); partial success is returned and logged. Nothing is fabricated on failure:
 * the last real readings simply age, and the engine abstains once they are stale.
 */
export const ingestHandler = async () => {
  const started = Date.now();
  let summary;
  try {
    summary = await ingest(new OpenAQ(await apiKey(), undefined, 250, { maxRetries: 2, maxDelayMs: 10000 }), store, grounds);
  } catch (e) {
    log('error', 'ingest_crashed', { error: (e as Error).message }); // never include the key: only the message
    throw e;
  }
  const failed = ingestFailed(summary);
  log(failed ? 'error' : 'info', failed ? 'ingest_failed' : 'ingest_ok', { ms: Date.now() - started, summary });
  if (failed) throw new Error('ingest failed for every ground');
  return summary;
};
