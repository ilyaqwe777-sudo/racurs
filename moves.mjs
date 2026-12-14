// The confirmed slot is the only reservation until both parties agree.
// Proposals live in the order snapshot, so no extra calendar locks are needed.
export function rescheduling({ get, run, getOrder, availableSlots, orderDetail, notifyOrder, fault, randomUUID }) {
  const hour = 3600000;
  function allowed(order) {
    return order.status === 'confirmed' && order.slot_start > Date.now() &&
      !get('SELECT 1 FROM photos WHERE order_id = ? LIMIT 1', order.id);
  }

  function choices(order) {
    if (!allowed(order)) return [];
    const { city, package: item } = JSON.parse(order.data);
    const profile = JSON.parse(order.profile_data);
    if (!profile.cities.includes(city)) return [];
    return availableSlots(order.profile_id, order.scope)
      .filter(slot => slot.city === city && slot.minutes >= item.duration);
  }

  function details(order) {
    const { move } = JSON.parse(order.data);
    const canMove = allowed(order);
    if (move?.status === 'waiting' && (!canMove || move.until <= Date.now())) {
      move.status = 'expired';
    }
    return { canMove, move };
  }

  // Called in a BEGIN IMMEDIATE transaction. Re-read all availability and
  // proposal details after the request body has been received.
  function change(ctx, id, action, input) {
    const { order, ownsProfile } = getOrder(ctx, id);
    const { canMove, move } = details(order);
    const actor = ownsProfile ? 'photographer' : 'client';
    const recipient = ownsProfile ? 'client' : 'photographer';
    const data = JSON.parse(order.data);
    const conflict = () => fault(409, 'Условия переноса изменились. Обновите заказ.');
    if (!canMove) throw conflict();
    let target = order.slot_id;
    let label;
    if (action === 'propose') {
      if (move?.status === 'waiting' || order.slot_start !== input.original) throw conflict();
      const slot = choices(order).find(item => item.id === input.slotId);
      if (!slot) throw fault(409, 'Это время недоступно для переноса.');
      data.move = {
        id: randomUUID(), by: actor, status: 'waiting', slotId: slot.id,
        localTime: slot.localTime, timezone: slot.timezone, previous: data.localTime,
        until: Math.min(Date.now() + 24 * hour, slot.start, order.slot_start),
      };
      label = 'Предложен перенос съёмки';
    } else {
      if (move?.status !== 'waiting' || move.id !== input.proposal) throw conflict();
      if (action === 'approve') {
        if (actor === move.by) throw fault(403, 'Подтверждение требуется от второй стороны.');
        const slot = choices(order).find(item => item.id === move.slotId);
        if (!slot) throw fault(409, 'Предложенное время занято. Исходная бронь сохранена. Отклоните предложение и выберите другое время.');
        target = slot.id;
        data.localTime = slot.localTime;
        data.timezone = slot.timezone;
        data.move.status = 'accepted';
        label = 'Съёмка перенесена';
      } else {
        data.move.status = actor === move.by ? 'withdrawn' : 'declined';
        label = actor === move.by ? 'Предложение отозвано' : 'Перенос отклонён';
      }
    }
    run('UPDATE orders SET slot_id=?, data=? WHERE id=?', target, JSON.stringify(data), id);
    notifyOrder(id, recipient, label);
    return orderDetail(ctx, id);
  }
  return { details, choices, change };
}
