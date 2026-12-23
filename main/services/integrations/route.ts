/** The shape of one integration API route, and the schema parts its table is written with. */
import type { Request, Response } from 'express';
import type { DatabaseAdmissionReservation } from '../../db';
import type { IntegrationActor } from '../change-context';
import type { VerifiedKey } from './keys';
import type { ApiRoute } from './openapi';
import type { WriteContext } from './orders';

export type ApiRequest = Request & {
  apiKey?: VerifiedKey;
  apiUserId?: string;
  integration?: IntegrationActor;
  databaseAdmissionReservation?: DatabaseAdmissionReservation;
};

type Reader = (req: ApiRequest, key: VerifiedKey, res: Response) => unknown;
type Writer = (context: WriteContext, req: ApiRequest) => unknown | Promise<unknown>;

/** `direct` answers at once: no Idempotency-Key, and no wait for other writes of the system. */
export type Route = ApiRoute &
  (
    | { method: 'get'; read: Reader }
    | { direct: true; read: Reader }
    | { write: Writer; created?: boolean; previewable?: boolean }
  );

export const text = { type: 'string' };
export const number = { type: 'number' };
export const flag = { type: 'boolean' };
export const nullableText = { type: 'string', nullable: true };
export const list = (items: object) => ({ type: 'array', items });
export const id = (req: Request, name = 'id') => String(req.params[name]);
