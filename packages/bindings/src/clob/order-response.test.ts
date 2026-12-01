import { describe, expect, expectTypeOf, it } from 'vitest';
import type { OrderId } from '../shared';
import {
  OrderPostStatus,
  OrderResponseErrorCode,
  OrderResponseSchema,
  OrderResponsesSchema,
} from './order-response';

describe('OrderResponseSchema', () => {
  it('normalizes empty making/taking amounts on a live order to zero', () => {
    const response = OrderResponseSchema.parse({
      errorMsg: '',
      makingAmount: '',
      orderID: 'order-1',
      status: 'live',
      success: true,
      takingAmount: '',
    });

    expect(response.ok).toBe(true);
    if (response.ok) {
      expectTypeOf(response.orderId).toEqualTypeOf<OrderId>();
      expect(response.status).toBe(OrderPostStatus.LIVE);
      expect(response.makingAmount).toBe('0');
      expect(response.takingAmount).toBe('0');
    }
  });

  it('passes populated making/taking amounts through unchanged', () => {
    const response = OrderResponseSchema.parse({
      errorMsg: '',
      makingAmount: '10.5',
      orderID: 'order-2',
      status: 'matched',
      success: true,
      takingAmount: '21',
      tradeIDs: ['trade-1'],
    });

    expect(response.ok).toBe(true);
    if (response.ok) {
      expect(response.makingAmount).toBe('10.5');
      expect(response.takingAmount).toBe('21');
    }
  });

  it('keeps the order id of an order canceled at placement', () => {
    const response = OrderResponseSchema.parse({
      errorMsg: '',
      makingAmount: '0',
      orderID: 'order-3',
      status: 'canceled',
      success: true,
      takingAmount: '0',
      tradeIDs: [],
    });

    expect(response).toEqual({
      ok: true,
      orderId: 'order-3',
      status: OrderPostStatus.CANCELED,
      makingAmount: '0',
      takingAmount: '0',
      tradeIds: [],
      transactionsHashes: [],
    });
  });

  it('keeps the order id of an order canceled after placement', () => {
    const response = OrderResponseSchema.parse({
      errorMsg: 'order was canceled while held',
      makingAmount: '0',
      orderID: 'order-4',
      status: 'canceled',
      success: true,
      takingAmount: '0',
    });

    expect(response).toStrictEqual({
      ok: false,
      code: OrderResponseErrorCode.UNKNOWN,
      message: 'order was canceled while held',
      orderId: 'order-4',
    });
  });

  it('omits the order id when the venue did not assign one', () => {
    const response = OrderResponseSchema.parse({
      errorMsg: 'invalid nonce',
      makingAmount: '0',
      orderID: '',
      status: '',
      success: false,
      takingAmount: '0',
    });

    expect(response).not.toHaveProperty('orderId');
  });

  it('maps a post-only mode rejection to the post_only_mode code', () => {
    const response = OrderResponseSchema.parse({
      errorMsg: 'post-only mode: only post-only orders and cancels are allowed',
      makingAmount: '',
      orderID: '',
      status: '',
      success: true,
      takingAmount: '',
    });

    expect(response.ok).toBe(false);
    if (!response.ok) {
      expect(response.code).toBe(OrderResponseErrorCode.POST_ONLY_MODE);
    }
  });

  it('maps batch post-only rejections to the post_only_mode code per order', () => {
    const rejection = {
      errorMsg: 'post-only mode: only post-only orders and cancels are allowed',
      makingAmount: '',
      orderID: '',
      status: '',
      success: true,
      takingAmount: '',
    };

    const responses = OrderResponsesSchema.parse([rejection, rejection]);

    expect(responses).toHaveLength(2);
    for (const response of responses) {
      expect(response.ok).toBe(false);
      if (!response.ok) {
        expect(response.code).toBe(OrderResponseErrorCode.POST_ONLY_MODE);
      }
    }
  });
});
