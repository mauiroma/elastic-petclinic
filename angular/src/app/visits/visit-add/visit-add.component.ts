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
import {Visit} from '../visit';
import {VisitService} from '../visit.service';
import {ActivatedRoute, Router} from '@angular/router';
import {PetService} from '../../pets/pet.service';
import {Pet} from '../../pets/pet';
import {PetType} from '../../pettypes/pettype';
import {Owner} from '../../owners/owner';

import moment from 'moment';
import {OwnerService} from '../../owners/owner.service';
import {VetService} from '../../vets/vet.service';
import {Vet} from '../../vets/vet';

@Component({
  selector: 'app-visit-add',
  standalone: false,
  templateUrl: './visit-add.component.html',
  styleUrls: ['./visit-add.component.css']
})
export class VisitAddComponent implements OnInit {

  visit: Visit;
  currentPet: Pet;
  currentOwner: Owner;
  currentPetType: PetType;
  addedSuccess = false;
  errorMessage: string;
  vets: Vet[] = [];
  previousVisits: Visit[] = [];

  constructor(private visitService: VisitService,
              private vetService: VetService,
              private petService: PetService,
              private ownerService: OwnerService,
              private router: Router,
              private route: ActivatedRoute,
              private cdr: ChangeDetectorRef) {
    this.visit = {} as Visit;
    this.currentPet = {} as Pet;
    this.currentOwner = {} as Owner;
    this.currentPetType = {} as PetType;

  }

  ngOnInit() {
    console.log(this.route.parent);
    const petId = this.route.snapshot.params.id;
    this.vetService.getVets().subscribe(vets => { this.vets = vets; this.cdr.detectChanges(); });
    this.visitService.getVisitsByPet(petId).subscribe(visits => { this.previousVisits = visits; this.cdr.detectChanges(); });
    this.petService.getPetById(petId).subscribe(
      pet => {
        this.currentPet = pet;
        this.currentPetType = this.currentPet.type;
        this.ownerService.getOwnerById(pet.ownerId).subscribe(
          owner => {
            this.currentOwner = owner;
            this.cdr.detectChanges();
          }
        );
        this.cdr.detectChanges();
      },
      error => { this.errorMessage = error as any; this.cdr.detectChanges(); });
  }

  onSubmit(visit: Visit) {
    visit.id = null;
    visit.petId = this.currentPet.id;
    const that = this;

    // format output from datepicker to short string yyyy-mm-dd format (rfc3339)
    visit.date = moment(visit.date).format('YYYY-MM-DD');

    this.visitService.addVisit(visit).subscribe(
      newVisit => {
        this.visit = newVisit;
        this.addedSuccess = true;
        this.cdr.detectChanges();
        that.gotoOwnerDetail();
      },
      error => { this.errorMessage = error as any; this.cdr.detectChanges(); }
    );
  }

  gotoOwnerDetail() {
    this.router.navigate(['/owners', this.currentOwner.id]);
  }

}
