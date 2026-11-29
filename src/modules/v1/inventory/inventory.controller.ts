import { Controller, Post, Body, HttpStatus, Get, Query, Param, Req } from '@nestjs/common';
import { InventoryService } from './inventory.service';
import { CreateInventoryDto } from './dto/create-inventory.dto';
import { catchAsync } from '../../../hoc/createAsync';
import { IResponse } from 'src/util/sendResponse';
import { Inventory } from './entities/inventory.entity';
import { InventoryItem } from './entities/inventoryitem.entity';

@Controller('v1/inventory')
export class InventoryController {
  constructor(private readonly inventoryService: InventoryService) {}

  @Post()
  create(@Body() createInventoryDto: CreateInventoryDto & {type:boolean},@Req() req:Request) {
    const organizationId=req.headers['x-organization-id']
       return catchAsync(async ():Promise<IResponse<Inventory>> => {
          const result = await this.inventoryService.addProductToInventory({...createInventoryDto,organizationId});
          return {
            success: true,
            message: 'stock update successfully',
            statusCode: HttpStatus.OK,
            data: result,
          };
        });
  }
  @Post('/reconcile-order-counters')
  reconcileOrderCounters(@Body() body: { confirm?: string }, @Req() req: any) {
    const organizationId = req.headers['x-organization-id'];
    return this.inventoryService.reconcileOrderCounters(
      organizationId,
      body?.confirm,
      req.user?.userId || req.user?.id,
    );
  }
@Get()
async loadAllInventory(
  @Req() req:any,
  @Query() query: { page?: number; limit?: number; searchProducts?: string },
) {
   const organizationId=req.headers['x-organization-id']
  return this.inventoryService.loadInventory(organizationId, query);
}
  @Get('/getbywarehouseproduct')
  loadStockByWarehouseAndProduct(@Query() query) {
       return catchAsync(async ():Promise<IResponse<InventoryItem>> => {
          const result = await this.inventoryService.loadInventoryByWarehouseProduct(query);
          return {
            success: true,
            message: 'stock update successfully',
            statusCode: HttpStatus.OK,
            data: result,
          };
        });
  }
  @Get('/warehouse-wise-stock')
  wirehouseWiseStock(@Req() req:Request,@Query() query) {
    const organizationId=req.headers['x-organization-id']
       return catchAsync(async ():Promise<IResponse<any>> => {
          const result = await this.inventoryService.getWarehouseWiseStock(organizationId,query?.warehouseId);
          return {
            success: true,
            message: 'stock retrived successfully',
            statusCode: HttpStatus.OK,
            data: result,
          };
        });
  }
  @Get('/historical-stock')
  historicalStock(@Req() req: Request, @Query() query: any) {
    const organizationId = req.headers['x-organization-id'] as string;
    return catchAsync(async () => ({
      success: true,
      message: 'Historical stock report retrieved successfully',
      statusCode: HttpStatus.OK,
      data: await this.inventoryService.getHistoricalStock(organizationId, query),
    }));
  }
  @Get('/:productId')
  loadStockByProductId(@Param('productId') productId:string) {
       return catchAsync(async ():Promise<IResponse<Inventory>> => {
          const result = await this.inventoryService.loadInventoryByProductId(productId);
          return {
            success: true,
            message: 'stock update successfully',
            statusCode: HttpStatus.OK,
            data: result,
          };
        });
  }
}
