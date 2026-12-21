import { switchVersion, watchVersion } from "./update.ts";

class Worker extends EventTarget {
  state: string;
  messages: unknown[] = [];
  constructor(state: string) {
    super();
    this.state = state;
  }
  postMessage(message: unknown) { this.messages.push(message); }
  become(state: string) {
    this.state = state;
    this.dispatchEvent(new Event("statechange"));
  }
}

function setup(workers: {active?: Worker; waiting?: Worker; installing?: Worker}) {
  const fake = Object.assign(new EventTarget(), {active: null, waiting: null, installing: null, ...workers});
  const registration = fake as unknown as ServiceWorkerRegistration;
  const seen = {notices: 0, reloads: 0};
  watchVersion(registration, () => seen.notices++);
  return {fake, seen, press: () => switchVersion(registration, () => seen.reloads++)};
}

function check(passed: boolean, message: string) {
  if (!passed) throw Error(message);
}

{
  const first = new Worker("installing");
  const {fake, seen} = setup({installing: first});
  Object.assign(fake, {installing: null, waiting: first});
  first.become("installed");
  Object.assign(fake, {waiting: null, active: first});
  first.become("activating");
  first.become("activated");
  check(seen.notices === 0, "初めて開いたときに更新を案内しました");
}

{
  const {seen} = setup({active: new Worker("activated"), waiting: new Worker("installed")});
  check(seen.notices === 1, "開く前から待機している版を案内しません");
}

{
  const {fake, seen, press} = setup({active: new Worker("activated")});
  const next = new Worker("installing");
  Object.assign(fake, {installing: next});
  fake.dispatchEvent(new Event("updatefound"));
  check(seen.notices === 0, "保存が終わる前の版を案内しました");
  Object.assign(fake, {installing: null, waiting: next});
  next.become("installed");
  check(seen.notices === 1, "開いている間に届いた版を案内しません");
  check(next.messages.length === 0 && seen.reloads === 0, "利用者が選ぶ前に切り替えました");
  press();
  check(next.messages.length === 1, "待機中の版に切り替えを伝えていません");
  next.become("activating");
  check(seen.reloads === 0, "切り替えが終わる前に読み込み直しました");
  next.become("activated");
  check(seen.reloads === 1, "切り替えた後に読み込み直していません");
}

{
  const next = new Worker("installed");
  const {fake, seen, press} = setup({active: new Worker("activated"), waiting: next});
  Object.assign(fake, {waiting: null, active: next});
  next.become("activating");
  next.become("activated");
  check(seen.reloads === 0, "別のタブの切り替えに合わせて読み込み直しました");
  press();
  check(seen.reloads === 1, "別のタブで切り替えた後に更新できません");
}
