/** Lambda entrypoints. Thin wiring only; logic lives in service.ts / api.ts so it is unit-testable. */
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { BatchWriteCommand, DynamoDBDocumentClient, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { makeApi } from './api';
import { OpenAQ } from './openaq';
import { ingest } from './service';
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
  return (cachedKey = r.Parameter.Value);
}

/** EventBridge-scheduled. Returns a per-ground summary that is logged to CloudWatch. */
export const ingestHandler = async () => {
  const summary = await ingest(new OpenAQ(await apiKey(), undefined, 250, { maxRetries: 2, maxDelayMs: 10000 }), store, grounds);
  console.log(JSON.stringify({ msg: 'ingest', summary }));
  return summary;
};
