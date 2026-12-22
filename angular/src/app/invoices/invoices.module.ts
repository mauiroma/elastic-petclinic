import {NgModule} from '@angular/core';
import {CommonModule} from '@angular/common';
import {InvoiceListComponent} from './invoice-list/invoice-list.component';
import {InvoiceService} from './invoice.service';
import {InvoicesRoutingModule} from './invoices-routing.module';

@NgModule({
  imports: [CommonModule, InvoicesRoutingModule],
  declarations: [InvoiceListComponent],
  providers: [InvoiceService]
})
export class InvoicesModule {
}
