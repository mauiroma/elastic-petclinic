import {ChangeDetectorRef, Component, OnInit} from '@angular/core';
import {finalize} from 'rxjs/operators';
import {Invoice, VetSummary} from '../invoice';
import {InvoiceService} from '../invoice.service';

@Component({
  selector: 'app-invoice-list',
  standalone: false,
  templateUrl: './invoice-list.component.html'
})
export class InvoiceListComponent implements OnInit {
  invoices: Invoice[] = [];
  summary: VetSummary[] = [];
  loaded = false;

  constructor(private invoiceService: InvoiceService, private cdr: ChangeDetectorRef) {
  }

  ngOnInit() {
    this.reload();
  }

  reload() {
    this.invoiceService.getSummary().subscribe(s => { this.summary = s; this.cdr.detectChanges(); });
    this.invoiceService.getInvoices().pipe(finalize(() => { this.loaded = true; this.cdr.detectChanges(); }))
      .subscribe(i => { this.invoices = i; this.cdr.detectChanges(); });
  }

  pay(invoice: Invoice) {
    this.invoiceService.pay(invoice.id).subscribe(() => this.reload());
  }

  delete(invoice: Invoice) {
    this.invoiceService.delete(invoice.id).subscribe(() => this.reload());
  }

  get totalOutstanding(): number {
    return this.summary.reduce((sum, v) => sum + v.outstanding, 0);
  }
}
