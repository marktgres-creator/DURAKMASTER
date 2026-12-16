// Ошибка, которую можно показать пользователю (code — для клиента: need_code, funds, frozen…).
export class Fail extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}
export const fail = (message, code) => {
  throw new Fail(message, code);
};
