import {Injectable} from '@angular/core';
import {HttpClient, HttpParams} from '@angular/common/http';
import {Observable} from 'rxjs';
import {catchError} from 'rxjs/operators';
import {environment} from '../../environments/environment';
import {HandleError, HttpErrorHandler} from '../error.service';
import {Invoice, VetSummary} from './invoice';

/** Talks to the billing service (Python): /petclinic/api/invoices */
@Injectable()
export class InvoiceService {

  private entityUrl = environment.REST_API_URL + 'invoices';
  private readonly handlerError: HandleError;

  constructor(private http: HttpClient, private httpErrorHandler: HttpErrorHandler) {
    this.handlerError = httpErrorHandler.createHandleError('InvoiceService');
  }

  getInvoices(): Observable<Invoice[]> {
    return this.http.get<Invoice[]>(this.entityUrl).pipe(catchError(this.handlerError('getInvoices', [])));
  }

  /** Invoices of the visits of a vet */
  getInvoicesByVet(vetId: number): Observable<Invoice[]> {
    return this.http.get<Invoice[]>(this.entityUrl, {params: new HttpParams().set('vetId', vetId)})
      .pipe(catchError(this.handlerError('getInvoicesByVet', [])));
  }

  getSummary(): Observable<VetSummary[]> {
    return this.http.get<VetSummary[]>(this.entityUrl + '/summary').pipe(catchError(this.handlerError('getSummary', [])));
  }

  pay(invoiceId: number): Observable<Invoice> {
    return this.http.post<Invoice>(`${this.entityUrl}/${invoiceId}/pay`, {})
      .pipe(catchError(this.handlerError('pay', {} as Invoice)));
  }

  delete(invoiceId: number): Observable<{}> {
    return this.http.delete(`${this.entityUrl}/${invoiceId}`)
      .pipe(catchError(this.handlerError('delete', {})));
  }
}
