export class ListSource<T> implements IDataSource {
  private rows: T[] = [];
  private listeners: Set<DataChangeListener> = new Set();
  totalCount(): number { return this.rows.length; }
  getData(index: number): T { return this.rows[index]; }
  registerDataChangeListener(listener: DataChangeListener): void { this.listeners.add(listener); }
  unregisterDataChangeListener(listener: DataChangeListener): void { this.listeners.delete(listener); }
  change(index: number): void { this.listeners.forEach((listener: DataChangeListener): void => listener.onDataChange(index)); }
  replace(rows: T[], key: (row: T) => string = (row: T): string => JSON.stringify(row)): void {
    const target = new Set(rows.map(key));
    const existing = new Set(this.rows.map(key));
    const previousOrder = this.rows.filter((row: T): boolean => target.has(key(row))).map(key);
    const nextOrder = rows.filter((row: T): boolean => existing.has(key(row))).map(key);
    if (previousOrder.some((value: string, index: number): boolean => value !== nextOrder[index])) {
      this.rows = rows.slice();
      this.listeners.forEach((listener: DataChangeListener): void => listener.onDataReloaded());
      return;
    }
    for (let index = this.rows.length - 1; index >= 0; index--) {
      if (target.has(key(this.rows[index]))) continue;
      this.rows.splice(index, 1);
      this.listeners.forEach((listener: DataChangeListener): void => listener.onDataDelete(index));
    }
    rows.forEach((row: T, index: number): void => {
      if (index < this.rows.length && key(this.rows[index]) === key(row)) {
        const changed = this.rows[index] !== row;
        this.rows[index] = row;
        if (changed) this.change(index);
      } else {
        this.rows.splice(index, 0, row);
        this.listeners.forEach((listener: DataChangeListener): void => listener.onDataAdd(index));
      }
    });
    while (this.rows.length > rows.length) {
      const index = this.rows.length - 1;
      this.rows.pop();
      this.listeners.forEach((listener: DataChangeListener): void => listener.onDataDelete(index));
    }
  }
}
