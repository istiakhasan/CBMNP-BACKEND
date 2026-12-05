import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { randomUUID } from 'crypto';
import { Product } from '../product/entity/product.entity';
import { InjectRepository } from '@nestjs/typeorm';
import { Inventory } from './entities/inventory.entity';
import { InventoryItem } from './entities/inventoryitem.entity';
import { ShopifyInventorySyncService } from '../shopify/shopify-inventory-sync.service';
import { Transaction } from '../transaction/entities/transaction.entity';

@Injectable()
export class InventoryService {
  constructor(
    @InjectRepository(Product)
    private readonly productRepository: Repository<Product>,
    @InjectRepository(Inventory)
    private readonly inventoryRepository: Repository<Inventory>,
    @InjectRepository(InventoryItem)
    private readonly inventoryItemRepository: Repository<InventoryItem>,
    private readonly dataSource: DataSource,
    private readonly shopifyInventorySync: ShopifyInventorySyncService,
  ) {}

  async addProductToInventory(
    createTransactionDto: any,
  ): Promise<Inventory & { type?: boolean }> {
    const {
      productId,
      quantity = 0,
      type,
      inventoryItems,
      expiredQuantity = 0,
      wastageQuantity = 0,
      organizationId,
      referenceNumber,
      remarks: userRemarks,
      performedByName,
    } = createTransactionDto;

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      const product = await queryRunner.manager.findOne(Product, {
        where: { id: productId },
      });
      if (!product) {
        throw new Error('Product not found');
      }

      let inventory = await queryRunner.manager.findOne(Inventory, {
        where: { productId },
      });

      if (!inventory) {
        inventory = queryRunner.manager.create(Inventory, {
          productId,
          organizationId,
          stock: 0,
          expiredQuantity: 0,
          wastageQuantity: 0,
        });
        await queryRunner.manager.save(inventory);
      }

      if (inventoryItems && inventoryItems.length > 0) {
        const itemsToSave = await Promise.all(
          inventoryItems.map(async (item: any) => {
            let isExist = await queryRunner.manager.findOne(InventoryItem, {
              where: {
                productId: item?.productId,
                locationId: item?.locationId,
              },
            });

            const itemQty = Number(item.quantity || 0);
            const itemWastage = Number(item.wastageQuantity || 0);
            const itemExpired = Number(item.expiredQuantity || 0);
            if (itemQty < 0 || itemWastage < 0 || itemExpired < 0) {
              throw new Error('Inventory quantities cannot be negative');
            }

            if (isExist) {
              if (!type && Number(isExist.quantity || 0) < itemQty) {
                throw new Error(`Insufficient warehouse stock for product ${item.productId}`);
              }
              isExist.quantity = type
                ? Number(isExist.quantity || 0) + itemQty
                : Number(isExist.quantity || 0) - itemQty;
              isExist.wastageQuantity = type
                ? Number(isExist.wastageQuantity || 0) + itemWastage
                : Number(isExist.wastageQuantity || 0) - itemWastage;
              isExist.expiredQuantity = type
                ? Number(isExist.expiredQuantity || 0) + itemExpired
                : Number(isExist.expiredQuantity || 0) - itemExpired;

              const inventoryItemTransaction = queryRunner.manager.create(
                'Transaction',
                {
                  productId: item.productId,
                  quantity: itemQty,
                  totalAmount: Number(product.regularPrice || 0) * itemQty,
                  type: type ? 'IN' : 'OUT',
                  inventoryId: inventory.productId,
                  locationId: item.locationId,
                  organizationId,
                  referenceType: type ? 'MANUAL_STOCK_IN' : 'MANUAL_STOCK_OUT',
                  referenceNumber: referenceNumber || null,
                  remarks:
                    userRemarks ||
                    `${type ? 'Manual Stock Added (+)' : 'Manual Stock Deducted (-)'} in warehouse inventory`,
                  performedByName: performedByName || 'Admin',
                },
              );
              await queryRunner.manager.save(inventoryItemTransaction);
              return isExist;
            } else {
              if (!type) {
                throw new Error(`Cannot deduct stock for product ${item.productId}: warehouse inventory does not exist`);
              }
              const a = queryRunner.manager.create(InventoryItem, {
                ...item,
                inventory: inventory,
                quantity: itemQty,
                wastageQuantity: itemWastage,
                expiredQuantity: itemExpired,
              });

              const inventoryItemTransaction = queryRunner.manager.create(
                'Transaction',
                {
                  productId: item.productId,
                  quantity: itemQty,
                  totalAmount: Number(product.regularPrice || 0) * itemQty,
                  type: type ? 'IN' : 'OUT',
                  inventoryId: inventory.productId,
                  locationId: item.locationId,
                  organizationId,
                  referenceType: type ? 'MANUAL_STOCK_IN' : 'MANUAL_STOCK_OUT',
                  referenceNumber: referenceNumber || null,
                  remarks:
                    userRemarks ||
                    `${type ? 'Initial Warehouse Stock Added (+)' : 'Stock Deducted (-)'}`,
                  performedByName: performedByName || 'Admin',
                },
              );
              await queryRunner.manager.save(inventoryItemTransaction);
              return a;
            }
          }),
        );
        await queryRunner.manager.save(InventoryItem, itemsToSave);

        // Recompute master stock from all warehouse items
        const allWarehouseItems = await queryRunner.manager.find(InventoryItem, {
          where: { productId },
        });
        inventory.stock = allWarehouseItems.reduce(
          (sum, wItem) => sum + Number(wItem.quantity || 0),
          0,
        );
      } else {
        const directQty = Number(quantity || 0);
        if (directQty < 0) throw new Error('Inventory quantity cannot be negative');
        if (!type && Number(inventory.stock || 0) < directQty) {
          throw new Error(`Insufficient master stock for product ${productId}`);
        }
        inventory.stock = type
          ? Number(inventory.stock || 0) + directQty
          : Number(inventory.stock || 0) - directQty;
        inventory.expiredQuantity = type
          ? Number(inventory.expiredQuantity || 0) + Number(expiredQuantity || 0)
          : Number(inventory.expiredQuantity || 0) - Number(expiredQuantity || 0);
        inventory.wastageQuantity = type
          ? Number(inventory.wastageQuantity || 0) + Number(wastageQuantity || 0)
          : Number(inventory.wastageQuantity || 0) - Number(wastageQuantity || 0);

        const transaction = queryRunner.manager.create('Transaction', {
          productId,
          quantity: directQty,
          organizationId,
          totalAmount: Number(product.regularPrice || 0) * directQty,
          type: type ? 'IN' : 'OUT',
          inventoryId: inventory.productId,
          referenceType: type ? 'MANUAL_STOCK_IN' : 'MANUAL_STOCK_OUT',
          referenceNumber: referenceNumber || null,
          remarks:
            userRemarks ||
            `${type ? 'Master Inventory Stock Added (+)' : 'Master Inventory Stock Deducted (-)'}`,
          performedByName: performedByName || 'Admin',
        });
        await queryRunner.manager.save(transaction);
      }

      const result = await queryRunner.manager.save(inventory);
      await queryRunner.commitTransaction();
      for (const item of inventoryItems || []) {
        if (item?.locationId) void this.shopifyInventorySync.sync(productId, item.locationId, organizationId).catch(() => undefined);
      }
      return result;
    } catch (error) {
      await queryRunner.rollbackTransaction();
      throw error;
    } finally {
      await queryRunner.release();
    }
  }

  /**
   * Reconstructs a product's balance from the immutable stock-movement ledger.
   * Opening is the balance immediately before the selected calendar date and
   * closing is the balance at the end of that date.
   */
  async getHistoricalStock(organizationId: string, query: any = {}) {
    const date = query.startDate || query.date || new Date().toISOString().slice(0, 10);
    const endDate = query.endDate || date;
    const start = new Date(`${date}T00:00:00.000Z`);
    if (Number.isNaN(start.getTime())) throw new Error('Invalid report date');
    const end = new Date(`${endDate}T00:00:00.000Z`);
    end.setUTCDate(end.getUTCDate() + 1);
    const warehouseId = query.warehouseId || null;
    const categoryId = query.categoryId || null;
    const search = query.searchTerm?.trim();

    const qb = this.productRepository
      .createQueryBuilder('product')
      .innerJoin(
        Transaction,
        'tx',
        'tx.productId = product.id AND tx.organizationId = :organizationId AND tx.transactionDate < :end'
          + (warehouseId ? ' AND tx.locationId = :warehouseId' : ''),
        { organizationId, end, ...(warehouseId ? { warehouseId } : {}) },
      )
      .where('product.organizationId = :organizationId', { organizationId })
      .andWhere('product.active IS NOT FALSE')
      .leftJoin('product.category', 'category')
      .select('product.id', 'productId')
      .addSelect('product.name', 'productName')
      .addSelect('product.sku', 'sku')
      .addSelect('category.label', 'category')
      .addSelect('product.purchasePrice', 'unitCost')
      .addSelect('product.salePrice', 'unitSalePrice')
      .addSelect("COALESCE(SUM(CASE WHEN tx.transactionDate < :start AND tx.type = 'IN' THEN tx.quantity WHEN tx.transactionDate < :start AND tx.type = 'OUT' THEN -tx.quantity ELSE 0 END), 0)", 'openingStock')
      .addSelect("COALESCE(SUM(CASE WHEN tx.transactionDate >= :start AND tx.type = 'IN' THEN tx.quantity ELSE 0 END), 0)", 'stockIn')
      .addSelect("COALESCE(SUM(CASE WHEN tx.transactionDate >= :start AND tx.type = 'OUT' THEN tx.quantity ELSE 0 END), 0)", 'stockOut')
      .addSelect("COALESCE(SUM(CASE WHEN tx.transactionDate >= :start AND tx.type = 'OUT' AND tx.referenceType IN ('ORDER_DISPATCH', 'DIRECT_DELIVERY') THEN tx.quantity ELSE 0 END), 0)", 'soldQuantity')
      .setParameter('start', start)
      .groupBy('product.id')
      .addGroupBy('product.name')
      .addGroupBy('product.sku')
      .addGroupBy('category.label')
      .addGroupBy('product.purchasePrice')
      .addGroupBy('product.salePrice')
      .orderBy('product.name', 'ASC');

    if (search) {
      qb.andWhere('(product.name ILIKE :search OR product.sku ILIKE :search)', {
        search: `%${search}%`,
      });
    }

    if (categoryId) {
      qb.andWhere('category.id = :categoryId', { categoryId });
    }

    const rows = await qb.getRawMany();
    return rows.map((row: any) => {
      const openingStock = Number(row.openingStock || 0);
      const stockIn = Number(row.stockIn || 0);
      const stockOut = Number(row.stockOut || 0);
      const soldQuantity = Number(row.soldQuantity || 0);
      return {
        productId: row.productId,
        productName: row.productName,
        sku: row.sku,
        category: row.category || 'Uncategorized',
        unitCost: Number(row.unitCost || 0),
        openingStock,
        stockIn,
        stockOut,
        soldQuantity,
        salesAmount: soldQuantity * Number(row.unitSalePrice || 0),
        closingStock: openingStock + stockIn - stockOut,
      };
    });
  }

  /**
   * Rebuilds derived order pipeline counters from the orders table. Physical
   * stock, procurement records, orders, and stock transactions are never
   * changed. `dryRun` is the default; applying requires an explicit phrase.
   */
  async reconcileOrderCounters(
    organizationId: string,
    confirm?: string,
    executedById?: string,
  ) {
    const buildSnapshot = async (manager: EntityManager) => {
      const masterRows = await manager.query(
        `SELECT id, "productId", "pendingReservedQuantity", "orderQue", "hoildQue", processing
         FROM inventory WHERE "organizationId" = $1`, [organizationId],
      );
      const masterTargets = await manager.query(
        `SELECT p."productId",
          COALESCE(SUM(p."productQuantity") FILTER (WHERE o."statusId" = 1), 0)::int AS pending,
          COALESCE(SUM(p."productQuantity") FILTER (WHERE o."statusId" = 2), 0)::int AS queue,
          COALESCE(SUM(p."productQuantity") FILTER (WHERE o."statusId" = 3), 0)::int AS hold,
          COALESCE(SUM(p."productQuantity") FILTER (WHERE o."statusId" IN (5, 6)), 0)::int AS processing
         FROM products p INNER JOIN orders o ON o.id = p."orderId"
         WHERE o."organizationId" = $1 GROUP BY p."productId"`, [organizationId],
      );
      const warehouseRows = await manager.query(
        `SELECT ii."productId", ii."locationId", ii."pendingReservedQuantity", ii."orderQue", ii."hoildQue", ii.processing
         FROM "inventoryItems" ii INNER JOIN warehouse w ON w.id = ii."locationId"
         WHERE w."organizationId" = $1`, [organizationId],
      );
      const warehouseTargets = await manager.query(
        `SELECT p."productId", o."locationId",
          COALESCE(SUM(p."productQuantity") FILTER (WHERE o."statusId" = 1), 0)::int AS pending,
          COALESCE(SUM(p."productQuantity") FILTER (WHERE o."statusId" = 2), 0)::int AS queue,
          COALESCE(SUM(p."productQuantity") FILTER (WHERE o."statusId" = 3), 0)::int AS hold,
          COALESCE(SUM(p."productQuantity") FILTER (WHERE o."statusId" IN (5, 6)), 0)::int AS processing
         FROM products p INNER JOIN orders o ON o.id = p."orderId"
         WHERE o."organizationId" = $1 AND o."locationId" IS NOT NULL
         GROUP BY p."productId", o."locationId"`, [organizationId],
      );
      const toNumber = (value: any) => Number(value || 0);
      const same = (row: any, target: any) =>
        toNumber(row.pendingReservedQuantity) === target.pending && toNumber(row.orderQue) === target.queue
        && toNumber(row.hoildQue) === target.hold && toNumber(row.processing) === target.processing;
      const masterMap = new Map(masterTargets.map((row: any) => [row.productId, {
        pending: toNumber(row.pending), queue: toNumber(row.queue), hold: toNumber(row.hold), processing: toNumber(row.processing),
      }]));
      const warehouseMap = new Map(warehouseTargets.map((row: any) => [`${row.productId}:${row.locationId}`, {
        pending: toNumber(row.pending), queue: toNumber(row.queue), hold: toNumber(row.hold), processing: toNumber(row.processing),
      }]));
      const current = (row: any) => ({ pending: toNumber(row.pendingReservedQuantity), queue: toNumber(row.orderQue), hold: toNumber(row.hoildQue), processing: toNumber(row.processing) });
      const masterChanges = masterRows.map((row: any) => ({ id: row.id, productId: row.productId, before: current(row), after: masterMap.get(row.productId) || { pending: 0, queue: 0, hold: 0, processing: 0 } }))
        .filter((row: any) => !same({ pendingReservedQuantity: row.before.pending, orderQue: row.before.queue, hoildQue: row.before.hold, processing: row.before.processing }, row.after));
      const warehouseChanges = warehouseRows.map((row: any) => ({ productId: row.productId, locationId: row.locationId, before: current(row), after: warehouseMap.get(`${row.productId}:${row.locationId}`) || { pending: 0, queue: 0, hold: 0, processing: 0 } }))
        .filter((row: any) => !same({ pendingReservedQuantity: row.before.pending, orderQue: row.before.queue, hoildQue: row.before.hold, processing: row.before.processing }, row.after));
      return { masterChanges, warehouseChanges };
    };

    if (confirm !== 'REBUILD_ORDER_COUNTERS') {
      const snapshot = await this.dataSource.transaction('SERIALIZABLE', buildSnapshot);
      return { dryRun: true, message: 'No data changed. Send confirm=REBUILD_ORDER_COUNTERS to apply.', masterChanges: snapshot.masterChanges, warehouseChanges: snapshot.warehouseChanges };
    }

    const auditId = randomUUID();
    const snapshot = await this.dataSource.transaction('SERIALIZABLE', async (manager) => {
      // The CLI must also work on an existing production database without a
      // separate schema deployment. This table is audit-only; it never
      // changes stock or orders and preserves the exact before/after values.
      await manager.query(`
        CREATE TABLE IF NOT EXISTS inventory_counter_reconciliation_audits (
          id uuid PRIMARY KEY,
          "organizationId" uuid NOT NULL,
          "executedById" uuid NULL,
          "beforeSnapshot" jsonb NOT NULL,
          "afterSnapshot" jsonb NOT NULL,
          "createdAt" TIMESTAMP NOT NULL DEFAULT now()
        )
      `);
      await manager.query(`
        CREATE INDEX IF NOT EXISTS "IDX_inventory_counter_reconciliation_audits_org_created"
          ON inventory_counter_reconciliation_audits ("organizationId", "createdAt" DESC)
      `);
      const changes = await buildSnapshot(manager);
      for (const row of changes.masterChanges) {
        await manager.update(Inventory, { id: row.id }, { pendingReservedQuantity: row.after.pending, orderQue: row.after.queue, hoildQue: row.after.hold, processing: row.after.processing });
      }
      for (const row of changes.warehouseChanges) {
        await manager.update(InventoryItem, { productId: row.productId, locationId: row.locationId }, { pendingReservedQuantity: row.after.pending, orderQue: row.after.queue, hoildQue: row.after.hold, processing: row.after.processing });
      }
      await manager.query(
        `INSERT INTO inventory_counter_reconciliation_audits (id, "organizationId", "executedById", "beforeSnapshot", "afterSnapshot")
         VALUES ($1, $2, $3, $4::jsonb, $5::jsonb)`,
        [auditId, organizationId, executedById || null, JSON.stringify(changes), JSON.stringify({ masterChanges: changes.masterChanges.map((x: any) => ({ ...x, before: x.after })), warehouseChanges: changes.warehouseChanges.map((x: any) => ({ ...x, before: x.after })) })],
      );
      return changes;
    });
    for (const row of snapshot.warehouseChanges) {
      void this.shopifyInventorySync.sync(row.productId, row.locationId, organizationId).catch(() => undefined);
    }
    return { dryRun: false, auditId, message: 'Order counters rebuilt. Physical stock and order records were not changed.', masterChanges: snapshot.masterChanges.length, warehouseChanges: snapshot.warehouseChanges.length };
  }

  async loadInventory(organizationId: string, query: any) {
    const { page = 1, limit = 10, searchProducts, warehouseId } = query;

    const qb = this.inventoryRepository
      .createQueryBuilder('inventory')
      .leftJoinAndSelect('inventory.product', 'product')
      .leftJoinAndSelect('inventory.transactions', 'transactions')
      .leftJoinAndSelect('inventory.inventoryItems', 'inventoryItems')
      .leftJoinAndSelect('inventoryItems.location', 'location')
      .where('inventory.organizationId = :organizationId', { organizationId });

    if (searchProducts) {
      qb.andWhere(
        '(product.name ILIKE :search OR product.sku ILIKE :search)',
        { search: `%${searchProducts}%` },
      );
    }

    if (warehouseId) {
      qb.andWhere('location.id = :warehouseId', { warehouseId });
    }

    const [data, total] = await qb
      .skip((Number(page) - 1) * Number(limit))
      .take(Number(limit))
      .getManyAndCount();

    const syncedData = data.map((inv) => {
      if (inv.inventoryItems && inv.inventoryItems.length > 0) {
        const computedStock = inv.inventoryItems.reduce(
          (sum, item) => sum + Number(item.quantity || 0),
          0,
        );
        inv.stock = computedStock;
      }
      return inv;
    });

    return { data: syncedData, total };
  }

  async loadInventoryByProductId(productId: string) {
    const result = await this.inventoryRepository.findOne({
      where: { productId: productId },
      relations: ['product', 'inventoryItems', 'inventoryItems.location'],
      order: { createdAt: 'DESC' },
    });

    return result;
  }

  async loadInventoryByWarehouseProduct(query: any) {
    const { productId, locationId } = query;
    const result = await this.inventoryItemRepository.findOne({
      where: { productId: productId, locationId: locationId },
      relations: ['product', 'location'],
      order: { createdAt: 'DESC' },
    });

    return result;
  }

  async getWarehouseWiseStock(organizationId: string, warehouseId?: string) {
    const query = this.inventoryItemRepository
      .createQueryBuilder('inventoryItem')
      .leftJoin('inventoryItem.location', 'warehouse')
      .leftJoin('inventoryItem.product', 'product')
      .where('warehouse.organizationId = :organizationId', { organizationId })
      .select([
        'warehouse.id AS warehouseId',
        'warehouse.name AS warehouseName',
        'product.id AS productId',
        'product.name AS productName',
        'SUM(inventoryItem.quantity) AS totalQuantity',
        'SUM(inventoryItem.processing) AS totalProcessing',
        'SUM(inventoryItem.hoildQue) AS totalHoldQueue',
        'SUM(inventoryItem.orderQue) AS totalOrderQueue',
      ]);

    if (warehouseId) {
      query.andWhere('warehouse.id = :warehouseId', { warehouseId });
    }

    const result = await query
      .groupBy('warehouse.id')
      .addGroupBy('warehouse.name')
      .addGroupBy('product.id')
      .addGroupBy('product.name')
      .getRawMany();

    return result;
  }
}
