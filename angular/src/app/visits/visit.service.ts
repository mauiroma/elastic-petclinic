/*
 *
 *  * Copyright 2016-2017 the original author or authors.
 *  *
 *  * Licensed under the Apache License, Version 2.0 (the "License");
 *  * you may not use this file except in compliance with the License.
 *  * You may obtain a copy of the License at
 *  *
 *  *      http://www.apache.org/licenses/LICENSE-2.0
 *  *
 *  * Unless required by applicable law or agreed to in writing, software
 *  * distributed under the License is distributed on an "AS IS" BASIS,
 *  * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 *  * See the License for the specific language governing permissions and
 *  * limitations under the License.
 *
 */

/**
 * @author Vitaliy Fedoriv
 */

import {Injectable} from '@angular/core';
import {Observable} from 'rxjs';
import {Visit} from './visit';
import {environment} from '../../environments/environment';
import {HandleError, HttpErrorHandler} from '../error.service';
import {HttpClient, HttpParams} from '@angular/common/http';
import {catchError, map, shareReplay} from 'rxjs/operators';
import {VetService} from '../vets/vet.service';

@Injectable()
export class VisitService {

  private entityUrl = environment.REST_API_URL + 'visits';

  private readonly handlerError: HandleError;

  /** vet id -> "First Last", loaded once and shared by every visit list on the page */
  private vetNames$: Observable<Map<number, string>>;

  constructor(private http: HttpClient, private httpErrorHandler: HttpErrorHandler, private vetService: VetService) {
    this.handlerError = httpErrorHandler.createHandleError('VisitService');
  }

  getVetNames(): Observable<Map<number, string>> {
    if (!this.vetNames$) {
      this.vetNames$ = this.vetService.getVets().pipe(
        map(vets => new Map(vets.map(v => [v.id, `${v.firstName} ${v.lastName}`] as [number, string]))),
        shareReplay(1)
      );
    }
    return this.vetNames$;
  }

  /** Visits of a pet (served by the .NET visits microservice) */
  getVisitsByPet(petId: number): Observable<Visit[]> {
    return this.http.get<Visit[]>(this.entityUrl, {params: new HttpParams().set('petId', petId)})
      .pipe(catchError(this.handlerError('getVisitsByPet', [])));
  }

  /** Visits assigned to a vet; by default only the ones still to be done (today or later) */
  getVisitsByVet(vetId: number, upcoming = true): Observable<Visit[]> {
    return this.http.get<Visit[]>(this.entityUrl, {params: new HttpParams().set('vetId', vetId).set('upcoming', upcoming)})
      .pipe(catchError(this.handlerError('getVisitsByVet', [])));
  }

  getUpcomingVisits(): Observable<Visit[]> {
    return this.http.get<Visit[]>(this.entityUrl, {params: new HttpParams().set('upcoming', true)})
      .pipe(catchError(this.handlerError('getUpcomingVisits', [])));
  }

  getVisits(): Observable<Visit[]> {
    return this.http.get<Visit[]>(this.entityUrl)
      .pipe(
        catchError(this.handlerError('getVisits', []))
      );
  }

  getVisitById(visitId: string): Observable<Visit> {
    return this.http.get<Visit>(this.entityUrl + '/' + visitId)
      .pipe(
        catchError(this.handlerError('getVisitById', {} as Visit))
      );
  }

  addVisit(visit: Visit): Observable<Visit> {
    return this.http.post<Visit>(this.entityUrl, this.toPayload(visit))
      .pipe(
        catchError(this.handlerError('addVisit', visit))
      );
  }

  updateVisit(visitId: string, visit: Visit): Observable<Visit> {
    return this.http.put<Visit>(this.entityUrl + '/' + visitId, this.toPayload(visit))
      .pipe(
        catchError(this.handlerError('updateVisit', visit))
      );
  }

  deleteVisit(visitId: string): Observable<number> {
    return this.http.delete<number>(this.entityUrl + '/' + visitId)
      .pipe(
        catchError(this.handlerError('deleteVisit', 0))
      );

  }

  private toPayload(visit: Visit) {
    return {petId: visit.petId, vetId: visit.vetId, date: visit.date, description: visit.description};
  }

}
