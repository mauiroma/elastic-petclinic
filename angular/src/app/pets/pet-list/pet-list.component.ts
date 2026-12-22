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

import {ChangeDetectorRef, Component, Input, OnInit} from '@angular/core';
import {Router} from '@angular/router';
import {PetService} from '../pet.service';
import {Pet} from '../pet';
import {Visit} from '../../visits/visit';
import {VisitService} from '../../visits/visit.service';

@Component({
  selector: 'app-pet-list',
  standalone: false,
  templateUrl: './pet-list.component.html',
  styleUrls: ['./pet-list.component.css']
})
export class PetListComponent implements OnInit {
  errorMessage: string;
  @Input() pet: Pet;
  responseStatus: number;
  deleteSuccess = false;
  visits: Visit[] = [];

  constructor(private router: Router, private petService: PetService, private visitService: VisitService,
              private cdr: ChangeDetectorRef) {
    this.pet = {} as Pet;
  }

  ngOnInit() {
    if (this.pet && this.pet.id) {
      this.visitService.getVisitsByPet(this.pet.id).subscribe(
        visits => { this.visits = visits; this.cdr.detectChanges(); });
    }
  }

  editPet(pet: Pet) {
    this.router.navigate(['/pets', pet.id, 'edit']);
  }

  deletePet(pet: Pet) {
    this.petService.deletePet(pet.id.toString()).subscribe(
      response => {
        this.deleteSuccess = true;
        this.pet = {} as Pet;
        this.cdr.detectChanges();
      },
      error => { this.errorMessage = error as any; this.cdr.detectChanges(); });
  }

  addVisit(pet: Pet) {
    this.router.navigate(['/pets', pet.id, 'visits', 'add']);
  }

}
