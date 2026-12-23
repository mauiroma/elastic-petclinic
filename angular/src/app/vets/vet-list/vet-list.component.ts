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

import {ChangeDetectorRef, Component, OnInit} from '@angular/core';
import {Vet} from '../vet';
import {VetService} from '../vet.service';
import {Router} from '@angular/router';
import {concatMap, finalize, switchMap} from 'rxjs/operators';
import {forkJoin, of} from 'rxjs';
import {Visit} from '../../visits/visit';
import {VisitService} from '../../visits/visit.service';
import {PetService} from '../../pets/pet.service';
import {Pet} from '../../pets/pet';
import {InvoiceService} from '../../invoices/invoice.service';

@Component({
  selector: 'app-vet-list',
  standalone: false,
  templateUrl: './vet-list.component.html',
  styleUrls: ['./vet-list.component.css']
})
export class VetListComponent implements OnInit {
  vets: Vet[];
  errorMessage: string;
  responseStatus: number;
  isVetDataReceived: boolean = false;
  /** vet id -> number of upcoming visits */
  upcomingCount = new Map<number, number>();
  selectedVet: Vet = null;
  selectedVisits: Visit[] = [];
  selectedPets = new Map<number, Pet>();
  loadingVisits = false;
  /** id of the vet whose visits are being closed */
  closingVetId: number = null;

  constructor(private vetService: VetService, private router: Router, private cdr: ChangeDetectorRef,
              private visitService: VisitService, private petService: PetService,
              private invoiceService: InvoiceService) {
    this.vets = [];
  }

  ngOnInit() {
    this.loadUpcomingCounts();
    this.vetService.getVets().pipe(
      finalize(() => {
        this.isVetDataReceived = true;
        this.cdr.detectChanges();
      })
    ).subscribe(
      vets => { this.vets = vets; this.cdr.detectChanges(); },
      error => { this.errorMessage = error as any; this.cdr.detectChanges(); });
  }

  private loadUpcomingCounts() {
    this.visitService.getUpcomingVisits().subscribe(visits => {
      this.upcomingCount = new Map();
      visits.forEach(v => this.upcomingCount.set(v.vetId, (this.upcomingCount.get(v.vetId) || 0) + 1));
      this.cdr.detectChanges();
    });
  }

  /**
   * Closes every visit of a vet: each invoice is marked as paid and then deleted (it stays in the billing totals),
   * then the visit is deleted. It keeps the demo data from growing forever.
   */
  closeAllVisits(vet: Vet) {
    if (!window.confirm(`Close all the visits of ${vet.firstName} ${vet.lastName}? Their invoices will be paid and deleted.`)) {
      return;
    }
    this.closingVetId = vet.id;
    forkJoin({
      visits: this.visitService.getVisitsByVet(vet.id, false),
      invoices: this.invoiceService.getInvoicesByVet(vet.id)
    }).pipe(
      switchMap(({visits, invoices}) => {
        const visitIds = new Set(visits.map(v => v.id));
        const operations = [
          ...invoices.filter(i => visitIds.has(i.visitId)).map(i =>
            (i.status === 'paid' ? of(null) : this.invoiceService.pay(i.id))
              .pipe(concatMap(() => this.invoiceService.delete(i.id)))),
          ...visits.map(v => this.visitService.deleteVisit(v.id.toString()))
        ];
        return operations.length > 0 ? forkJoin(operations) : of([]);
      }),
      finalize(() => {
        this.closingVetId = null;
        this.selectedVet = null;
        this.loadUpcomingCounts();
      })
    ).subscribe();
  }

  deleteVet(vet: Vet) {
    this.vetService.deleteVet(vet.id.toString()).subscribe(
      response => {
        this.responseStatus = response;
        this.vets = this.vets.filter(currentItem => !(currentItem.id === vet.id));
        this.cdr.detectChanges();
      },
      error => { this.errorMessage = error as any; this.cdr.detectChanges(); });
  }

  /** Toggles the list of upcoming visits of a vet (loaded from the visits microservice) */
  toggleVisits(vet: Vet) {
    if (this.selectedVet && this.selectedVet.id === vet.id) {
      this.selectedVet = null;
      return;
    }
    this.selectedVet = vet;
    this.selectedVisits = [];
    this.selectedPets = new Map();
    this.loadingVisits = true;
    this.visitService.getVisitsByVet(vet.id, true).subscribe(visits => {
      this.selectedVisits = visits;
      const petIds = Array.from(new Set(visits.map(v => v.petId)));
      if (petIds.length === 0) {
        this.loadingVisits = false;
        this.cdr.detectChanges();
        return;
      }
      forkJoin(petIds.map(id => this.petService.getPetById(id))).subscribe(pets => {
        pets.forEach(p => this.selectedPets.set(p.id, p));
        this.loadingVisits = false;
        this.cdr.detectChanges();
      });
    });
  }

  gotoOwner(pet: Pet) {
    this.router.navigate(['/owners', pet.ownerId]);
  }

  /** Notifications of the last hour sent to this vet */
  gotoNotifications(vet: Vet) {
    this.router.navigate(['/notifications'], {queryParams: {vetId: vet.id}});
  }

  gotoHome() {
    this.router.navigate(['/welcome']);
  }

  addVet() {
    this.router.navigate(['/vets/add']);
  }

  editVet(vet: Vet) {
    this.router.navigate(['/vets', vet.id, 'edit']);
  }
}
